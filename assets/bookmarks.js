/**
 * Redesigned Bookmark System for Re:Zero Arc 10 — Bunko Edition:
 * - Subtle hover margin ribbon button on every paragraph (1-click toggle)
 * - In-text visual highlight & ribbon pill on bookmarked paragraphs (with note preview)
 * - Floating selection toolbar: Copy / Save quote / Save with note
 * - Touch long-press (480ms, scroll-safe) to toggle paragraph bookmark on mobile
 * - Keyboard shortcut `B` and 1-click "Запомнить текущее место" for active reading spot
 * - Rich Bunko modal: "В этой главе" / "Все главы", category filters, live search,
 *   inline personal notes, grouped by chapter order, copy quote, and Undo deletion!
 */
(function (global) {
  'use strict';

  const KEY = 'rezero-bookmarks-v1';
  const RIBBON_OUTLINE_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';
  const RIBBON_FILLED_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';

  let items = [];
  let toolbar = null;
  let onJumpHandler = null;
  let onTocRefreshHandler = null;
  let getCurrentChapterFn = null;
  let getManifestFn = null;

  // Dialog UI state
  let scope = 'chapter'; // 'chapter' | 'all'
  let categoryFilter = 'all'; // 'all' | 'spot' | 'quote' | 'noted'
  let searchQuery = '';
  let editingNoteId = null;

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((x) => x && typeof x.id === 'string' && typeof x.chapterId === 'string' && Number.isInteger(x.blockIndex) && typeof x.quote === 'string')
        .map((x) => ({
          id: x.id,
          chapterId: x.chapterId,
          chapterTitle: x.chapterTitle || x.chapterId,
          blockIndex: x.blockIndex,
          totalBlocks: Number.isInteger(x.totalBlocks) ? x.totalBlocks : 0,
          quote: x.quote,
          kind: x.kind === 'spot' ? 'spot' : 'quote',
          note: typeof x.note === 'string' ? x.note : '',
          createdAt: x.createdAt || new Date().toISOString(),
        }));
    } catch {
      return [];
    }
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
      return true;
    } catch {
      global.BunkoReader.showToast?.('Хранилище недоступно');
      return false;
    }
  }

  function getChapterBookmarkCount(chapterId) {
    if (!chapterId) return 0;
    return items.reduce((acc, x) => (x.chapterId === chapterId ? acc + 1 : acc), 0);
  }

  function syncBookmarkHeader() {
    const badge = document.getElementById('bm-count-badge');
    const btn = document.getElementById('open-bookmarks-btn');
    const ch = getCurrentChapterFn?.();
    const chapterCount = ch ? getChapterBookmarkCount(ch.id) : 0;

    if (badge) {
      badge.hidden = items.length === 0;
      badge.textContent = String(items.length);
    }
    if (btn) {
      btn.classList.toggle('has-chapter-bm', chapterCount > 0);
      btn.title = ch && chapterCount > 0
        ? `Закладки (в этой главе: ${chapterCount}, всего: ${items.length})`
        : (items.length ? `Закладки (всего: ${items.length})` : 'Закладки (клавиша B)');
    }
  }

  function getProseBlocks() {
    const prose = document.getElementById('bunko-prose');
    if (!prose) return [];
    return Array.from(prose.querySelectorAll('p, .dialogue-block')).filter((el) => {
      if (el.closest('.moment-dread')) return false;
      if (el.closest('.jp-minute')) return false;
      if (el.closest('.chapter-end-block')) return false;
      return Boolean(el.textContent.trim());
    });
  }

  function extractBlockText(block) {
    const clone = block.cloneNode(true);
    clone.querySelectorAll('.p-bm-btn, .p-bm-pill').forEach((n) => n.remove());
    return clone.textContent.replace(/\s+/g, ' ').trim();
  }

  function syncParagraphVisuals() {
    const ch = getCurrentChapterFn?.();
    const blocks = getProseBlocks();
    if (!ch || !blocks.length) {
      syncBookmarkHeader();
      return;
    }

    const byBlock = new Map();
    for (const bm of items) {
      if (bm.chapterId !== ch.id) continue;
      if (!byBlock.has(bm.blockIndex)) byBlock.set(bm.blockIndex, []);
      byBlock.get(bm.blockIndex).push(bm);
    }

    blocks.forEach((block, idx) => {
      const list = byBlock.get(idx) || [];
      const active = list.length > 0;
      block.classList.toggle('is-bookmarked', active);

      const btn = block.querySelector(':scope > .p-bm-btn');
      if (btn) {
        btn.innerHTML = active ? RIBBON_FILLED_SVG : RIBBON_OUTLINE_SVG;
        btn.setAttribute('aria-pressed', String(active));
        btn.title = active ? 'Убрать закладку с абзаца' : 'Поставить закладку на абзац';
      }

      let pill = block.querySelector(':scope > .p-bm-pill');
      if (active) {
        if (!pill) {
          pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'p-bm-pill';
          pill.addEventListener('click', (e) => {
            e.stopPropagation();
            openDialog({ focusBookmarkId: list[0]?.id, initialScope: 'chapter' });
          });
          block.insertBefore(pill, block.firstChild);
        }
        const primary = list[0];
        const label = list.length > 1
          ? `Закладок: ${list.length}`
          : (primary.kind === 'spot' ? 'Место чтения' : 'Цитата');
        const noteText = list.find((b) => b.note)?.note || '';
        pill.innerHTML = '';
        const iconWrap = document.createElement('span');
        iconWrap.className = 'p-bm-pill__icon';
        iconWrap.innerHTML = RIBBON_FILLED_SVG;
        const lbl = document.createElement('span');
        lbl.textContent = label;
        pill.append(iconWrap, lbl);
        if (noteText) {
          const noteSpan = document.createElement('span');
          noteSpan.className = 'p-bm-pill__note';
          noteSpan.textContent = `· ${noteText.length > 48 ? noteText.slice(0, 45) + '…' : noteText}`;
          pill.appendChild(noteSpan);
        }
      } else if (pill) {
        pill.remove();
      }
    });

    syncBookmarkHeader();
  }

  function indexBlocks() {
    const blocks = getProseBlocks();
    blocks.forEach((block, idx) => {
      block.dataset.readerBlock = String(idx);
      block.classList.add('bm-target');

      if (!block.querySelector(':scope > .p-bm-btn')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'p-bm-btn';
        btn.setAttribute('aria-label', `Закладка на абзац ${idx + 1}`);
        btn.setAttribute('aria-pressed', 'false');
        btn.innerHTML = RIBBON_OUTLINE_SVG;
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleParagraphBookmark(block, idx);
        });
        block.appendChild(btn);
      }
    });
    syncParagraphVisuals();
  }

  function addBookmark({ quote, blockIndex, kind = 'quote', note = '' }) {
    const ch = getCurrentChapterFn?.();
    if (!ch || blockIndex < 0) return null;
    const blocks = getProseBlocks();
    const clean = String(quote || '').replace(/\s+/g, ' ').trim().slice(0, 460);
    if (!clean) return null;

    const existing = items.find(
      (x) => x.chapterId === ch.id && x.blockIndex === blockIndex && x.quote === clean
    );
    if (existing) {
      global.BunkoReader.showToast?.('Такая закладка уже сохранена');
      return existing;
    }

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chapterId: ch.id,
      chapterTitle: `${ch.number} · ${ch.cardTitle}`,
      blockIndex,
      totalBlocks: blocks.length,
      quote: clean,
      kind,
      note: String(note || '').trim(),
      createdAt: new Date().toISOString(),
    };

    items.unshift(entry);
    if (save()) {
      syncParagraphVisuals();
      renderDialogIfOpen();
      return entry;
    }
    return null;
  }

  function removeBookmarkById(id, { withUndo = true } = {}) {
    const idx = items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    const [removed] = items.splice(idx, 1);
    if (editingNoteId === id) editingNoteId = null;
    save();
    syncParagraphVisuals();
    renderDialogIfOpen();
    onTocRefreshHandler?.();

    if (withUndo) {
      global.BunkoReader.showToast?.('Закладка удалена', {
        actionLabel: 'Отменить',
        onAction: () => {
          items.splice(Math.min(idx, items.length), 0, removed);
          save();
          syncParagraphVisuals();
          renderDialogIfOpen();
          onTocRefreshHandler?.();
          global.BunkoReader.showToast?.('Закладка восстановлена');
        },
      });
    }
  }

  function updateNote(id, nextNote) {
    const target = items.find((x) => x.id === id);
    if (!target) return;
    target.note = String(nextNote || '').trim().slice(0, 300);
    save();
    syncParagraphVisuals();
    renderDialogIfOpen();
    global.BunkoReader.showToast?.(target.note ? 'Заметка сохранена' : 'Заметка очищена');
  }

  function toggleParagraphBookmark(block, blockIndex) {
    const ch = getCurrentChapterFn?.();
    if (!ch) return;

    const existingOnBlock = items.filter((x) => x.chapterId === ch.id && x.blockIndex === blockIndex);
    if (existingOnBlock.length > 0) {
      const snapshot = [...items];
      items = items.filter((x) => !(x.chapterId === ch.id && x.blockIndex === blockIndex));
      save();
      syncParagraphVisuals();
      renderDialogIfOpen();
      onTocRefreshHandler?.();
      global.BunkoReader.showToast?.(
        existingOnBlock.length > 1 ? `Удалены закладки абзаца (${existingOnBlock.length})` : 'Закладка снята',
        {
          actionLabel: 'Отменить',
          onAction: () => {
            items = snapshot;
            save();
            syncParagraphVisuals();
            renderDialogIfOpen();
            onTocRefreshHandler?.();
          },
        }
      );
      return;
    }

    const text = extractBlockText(block);
    const created = addBookmark({ quote: text, blockIndex, kind: 'spot' });
    if (created) {
      block.classList.add('bm-pop');
      setTimeout(() => block.classList.remove('bm-pop'), 500);
      global.BunkoReader.showToast?.(`Место чтения сохранено (абз. ${blockIndex + 1})`);
    }
  }

  function findCurrentViewportBlock() {
    const blocks = getProseBlocks();
    if (!blocks.length) return null;
    const anchorY = Math.min(window.innerHeight * 0.34, 280);
    let best = blocks[0];
    let bestDist = Infinity;
    for (const block of blocks) {
      const rect = block.getBoundingClientRect();
      if (rect.bottom < 64) continue;
      const dist = Math.abs(rect.top - anchorY);
      if (dist < bestDist) {
        bestDist = dist;
        best = block;
      }
      if (rect.top > anchorY + 120) break;
    }
    return best;
  }

  function bookmarkCurrentReadingSpot() {
    const ch = getCurrentChapterFn?.();
    if (!ch) return;
    const block = findCurrentViewportBlock();
    if (!block) return;
    const idx = Number(block.dataset.readerBlock);
    const text = extractBlockText(block);
    const existing = items.find((x) => x.chapterId === ch.id && x.blockIndex === idx);
    if (existing) {
      global.BunkoReader.showToast?.(`Абзац ${idx + 1} уже в закладках`);
      return;
    }
    const created = addBookmark({ quote: text, blockIndex: idx, kind: 'spot' });
    if (created) {
      block.classList.add('bookmark-flash');
      setTimeout(() => block.classList.remove('bookmark-flash'), 1200);
      global.BunkoReader.showToast?.(`Сохранено текущее место (абз. ${idx + 1})`);
    }
  }

  function copyText(text) {
    if (!text) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => global.BunkoReader.showToast?.('Текст скопирован'),
        () => fallbackCopy(text)
      );
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    global.BunkoReader.showToast?.(ok ? 'Текст скопирован' : 'Не удалось скопировать');
  }

  /* ── Floating Selection Toolbar ── */
  function getSelectionContext() {
    const sel = window.getSelection();
    const txt = sel?.toString().replace(/\s+/g, ' ').trim();
    const prose = document.getElementById('bunko-prose');
    if (!txt || !sel.rangeCount || !prose || !getCurrentChapterFn?.()) return null;
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const block = el?.closest?.('[data-reader-block]');
    if (!block || !prose.contains(block)) return null;
    return { text: txt, block, blockIndex: Number(block.dataset.readerBlock), rect: range.getBoundingClientRect() };
  }

  function ensureToolbar() {
    if (toolbar) return;
    toolbar = document.createElement('div');
    toolbar.className = 'selection-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Действия с выделенным текстом');

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = 'Копировать';
    copyBtn.addEventListener('click', () => {
      const ctx = getSelectionContext();
      if (ctx) copyText(ctx.text);
      hideToolbar();
      window.getSelection()?.removeAllRanges();
    });

    const quoteBtn = document.createElement('button');
    quoteBtn.type = 'button';
    quoteBtn.className = 'sel-btn-accent';
    quoteBtn.textContent = 'В закладки';
    quoteBtn.addEventListener('click', () => {
      const ctx = getSelectionContext();
      if (ctx) {
        const created = addBookmark({ quote: ctx.text, blockIndex: ctx.blockIndex, kind: 'quote' });
        if (created) global.BunkoReader.showToast?.('Цитата добавлена в закладки');
      }
      hideToolbar();
      window.getSelection()?.removeAllRanges();
    });

    const noteBtn = document.createElement('button');
    noteBtn.type = 'button';
    noteBtn.textContent = 'С заметкой…';
    noteBtn.addEventListener('click', () => {
      const ctx = getSelectionContext();
      hideToolbar();
      window.getSelection()?.removeAllRanges();
      if (!ctx) return;
      const created = addBookmark({ quote: ctx.text, blockIndex: ctx.blockIndex, kind: 'quote' });
      if (created) {
        editingNoteId = created.id;
        openDialog({ initialScope: 'chapter', focusNoteId: created.id });
      }
    });

    toolbar.append(copyBtn, quoteBtn, noteBtn);
    toolbar.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.appendChild(toolbar);
  }

  function hideToolbar() {
    if (toolbar) toolbar.classList.remove('visible');
  }

  function updateToolbar() {
    const ctx = getSelectionContext();
    if (!ctx || ctx.rect.width === 0) {
      hideToolbar();
      return;
    }
    ensureToolbar();
    const tbWidth = 285;
    const top = ctx.rect.top > 64 ? ctx.rect.top - 50 : ctx.rect.bottom + 10;
    const left = Math.min(Math.max(10, ctx.rect.left + ctx.rect.width / 2 - tbWidth / 2), window.innerWidth - tbWidth - 10);
    toolbar.style.top = `${Math.max(10, top)}px`;
    toolbar.style.left = `${left}px`;
    toolbar.classList.add('visible');
  }

  /* ── Relative Russian Date Formatting ── */
  function formatDateLabel(iso) {
    try {
      const d = new Date(iso);
      const now = new Date();
      const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const startDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const diffDays = Math.round((startToday - startDate) / 86400000);
      if (diffDays === 0) return 'сегодня';
      if (diffDays === 1) return 'вчера';
      return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
    } catch {
      return '';
    }
  }

  /* ── Bookmarks Modal Dialog ── */
  function renderDialogIfOpen() {
    const dialog = document.getElementById('bookmarks-dialog');
    if (dialog?.open) renderDialog();
  }

  function openDialog({ initialScope, focusNoteId = null } = {}) {
    const dialog = document.getElementById('bookmarks-dialog');
    if (!dialog) return;
    const ch = getCurrentChapterFn?.();
    if (initialScope) {
      scope = initialScope;
    } else if (ch) {
      scope = getChapterBookmarkCount(ch.id) > 0 ? 'chapter' : 'all';
    } else {
      scope = 'all';
    }
    if (focusNoteId) editingNoteId = focusNoteId;
    renderDialog();
    if (!dialog.open) dialog.showModal();
    if (focusNoteId) {
      requestAnimationFrame(() => {
        const ta = dialog.querySelector(`[data-note-input="${focusNoteId}"]`);
        ta?.focus();
      });
    }
  }

  function renderDialog() {
    const dialog = document.getElementById('bookmarks-dialog');
    if (!dialog) return;

    const currentCh = getCurrentChapterFn?.();
    const manifest = getManifestFn?.();
    const chapterOrderMap = new Map();
    const chapterMetaMap = new Map();
    if (manifest?.chapters) {
      manifest.chapters.forEach((c, idx) => {
        chapterOrderMap.set(c.id, idx);
        chapterMetaMap.set(c.id, c);
      });
    }

    if (!currentCh && scope === 'chapter') scope = 'all';

    const chapterCount = currentCh ? getChapterBookmarkCount(currentCh.id) : 0;
    const totalCount = items.length;
    const q = searchQuery.trim().toLocaleLowerCase('ru');

    let filtered = items.filter((b) => {
      if (scope === 'chapter' && currentCh && b.chapterId !== currentCh.id) return false;
      if (categoryFilter === 'spot' && b.kind !== 'spot') return false;
      if (categoryFilter === 'quote' && b.kind !== 'quote') return false;
      if (categoryFilter === 'noted' && !b.note) return false;
      if (q) {
        const hay = `${b.quote} ${b.note} ${b.chapterTitle}`.toLocaleLowerCase('ru');
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (scope === 'chapter') {
      filtered.sort((a, b) => a.blockIndex - b.blockIndex);
    } else {
      filtered.sort((a, b) => {
        const oa = chapterOrderMap.has(a.chapterId) ? chapterOrderMap.get(a.chapterId) : 9999;
        const ob = chapterOrderMap.has(b.chapterId) ? chapterOrderMap.get(b.chapterId) : 9999;
        if (oa !== ob) return oa - ob;
        return a.blockIndex - b.blockIndex;
      });
    }

    dialog.querySelector('.bm-modal')?.remove();
    const wrap = document.createElement('div');
    wrap.className = 'bm-modal';

    // Header
    const head = document.createElement('div');
    head.className = 'bm-modal__head';
    head.innerHTML = `
      <div>
        <h2 id="bookmarks-title">Закладки</h2>
        <div class="bm-modal__sub">${totalCount ? `Сохранено всего: ${totalCount}` : 'Сохраняйте важные цитаты и места чтения'}</div>
      </div>
    `;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-close-btn';
    closeBtn.setAttribute('aria-label', 'Закрыть закладки');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => { editingNoteId = null; dialog.close(); });
    head.appendChild(closeBtn);
    wrap.appendChild(head);

    // Quick-save current spot banner when reading a chapter
    if (currentCh) {
      const spotBlock = findCurrentViewportBlock();
      const spotIdx = spotBlock ? Number(spotBlock.dataset.readerBlock) : 0;
      const quickBar = document.createElement('div');
      quickBar.className = 'bm-quick-bar';
      quickBar.innerHTML = `
        <div class="bm-quick-bar__info">
          <strong>${currentCh.number} · ${currentCh.cardTitle}</strong>
          <small>Текущая позиция: абзац ${spotIdx + 1}</small>
        </div>
      `;
      const quickBtn = document.createElement('button');
      quickBtn.type = 'button';
      quickBtn.className = 'btn btn--primary bm-quick-btn';
      quickBtn.textContent = '+ Запомнить место';
      quickBtn.addEventListener('click', () => {
        bookmarkCurrentReadingSpot();
        scope = 'chapter';
        renderDialog();
      });
      quickBar.appendChild(quickBtn);
      wrap.appendChild(quickBar);
    }

    // Scope tabs + search + filters
    if (totalCount > 0 || currentCh) {
      const controls = document.createElement('div');
      controls.className = 'bm-controls';

      if (currentCh) {
        const seg = document.createElement('div');
        seg.className = 'bm-scope-row';
        const tabs = [
          ['chapter', `В этой главе (${chapterCount})`],
          ['all', `Все главы (${totalCount})`],
        ];
        for (const [val, label] of tabs) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'bm-scope-btn' + (scope === val ? ' active' : '');
          b.textContent = label;
          b.addEventListener('click', () => {
            scope = val;
            renderDialog();
          });
          seg.appendChild(b);
        }
        controls.appendChild(seg);
      }

      if (totalCount > 0) {
        const filterRow = document.createElement('div');
        filterRow.className = 'bm-filter-row';

        const pills = document.createElement('div');
        pills.className = 'bm-filter-pills';
        const cats = [
          ['all', 'Все'],
          ['spot', 'Места'],
          ['quote', 'Цитаты'],
          ['noted', 'С заметками'],
        ];
        for (const [val, label] of cats) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'chip-btn bm-chip' + (categoryFilter === val ? ' active' : '');
          b.textContent = label;
          b.addEventListener('click', () => {
            categoryFilter = val;
            renderDialog();
          });
          pills.appendChild(b);
        }

        const search = document.createElement('input');
        search.type = 'search';
        search.className = 'bunko-input bm-search';
        search.placeholder = 'Поиск по закладкам…';
        search.value = searchQuery;
        search.addEventListener('input', (e) => {
          searchQuery = e.target.value;
          const pos = e.target.selectionStart;
          renderDialog();
          const fresh = dialog.querySelector('.bm-search');
          if (fresh) {
            fresh.focus();
            fresh.setSelectionRange(pos, pos);
          }
        });

        filterRow.append(pills, search);
        controls.appendChild(filterRow);
      }

      wrap.appendChild(controls);
    }

    // List container
    const listWrap = document.createElement('div');
    listWrap.className = 'bm-list';

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'bm-empty-box';
      if (totalCount === 0) {
        empty.innerHTML = `
          <div class="bm-empty-title">Закладок пока нет</div>
          <p>Наведите на любой абзац и нажмите на иконку ленты, выделите цитату, удерживайте абзац на телефоне или нажмите клавишу <kbd>B</kbd>.</p>
        `;
      } else if (scope === 'chapter' && chapterCount === 0) {
        empty.innerHTML = `
          <div class="bm-empty-title">В этой главе пока нет закладок</div>
          <p>Нажмите «+ Запомнить место» выше или переключитесь на вкладку «Все главы».</p>
        `;
      } else {
        empty.innerHTML = `
          <div class="bm-empty-title">Ничего не найдено</div>
          <p>Попробуйте изменить фильтр или очистить строку поиска.</p>
        `;
      }
      listWrap.appendChild(empty);
    } else {
      let lastChapterId = null;
      for (const item of filtered) {
        // Chapter group header when viewing "Все главы"
        if (scope === 'all' && item.chapterId !== lastChapterId) {
          lastChapterId = item.chapterId;
          const meta = chapterMetaMap.get(item.chapterId);
          const grpHead = document.createElement('div');
          grpHead.className = 'bm-group-head';
          grpHead.textContent = meta
            ? `${meta.volume} · ${meta.number} — ${meta.cardTitle}`
            : item.chapterTitle;
          listWrap.appendChild(grpHead);
        }

        const card = document.createElement('article');
        card.className = 'bm-card';

        const metaRow = document.createElement('div');
        metaRow.className = 'bm-card__meta';

        const leftMeta = document.createElement('div');
        leftMeta.className = 'bm-card__tags';

        const typePill = document.createElement('span');
        typePill.className = 'bm-type-pill' + (item.kind === 'spot' ? ' is-spot' : ' is-quote');
        typePill.textContent = item.kind === 'spot' ? 'Место чтения' : 'Цитата';

        const posPill = document.createElement('span');
        posPill.className = 'bm-pos-text';
        const pct = item.totalBlocks > 0 ? ` · ${Math.min(100, Math.round(((item.blockIndex + 1) / item.totalBlocks) * 100))}%` : '';
        posPill.textContent = `Абзац ${item.blockIndex + 1}${pct}`;

        leftMeta.append(typePill, posPill);

        const dateEl = document.createElement('span');
        dateEl.className = 'bm-date';
        dateEl.textContent = formatDateLabel(item.createdAt);

        metaRow.append(leftMeta, dateEl);

        const quoteBtn = document.createElement('button');
        quoteBtn.type = 'button';
        quoteBtn.className = 'bm-card__quote';
        quoteBtn.textContent = item.quote.length > 230 ? `${item.quote.slice(0, 227)}…` : item.quote;
        quoteBtn.title = 'Перейти к этому месту в главе';
        quoteBtn.addEventListener('click', () => {
          editingNoteId = null;
          dialog.close();
          onJumpHandler?.(item.chapterId, item.blockIndex);
        });

        card.append(metaRow, quoteBtn);

        // Existing note or inline note editor
        if (editingNoteId === item.id) {
          const editor = document.createElement('div');
          editor.className = 'bm-note-editor';
          const ta = document.createElement('textarea');
          ta.rows = 2;
          ta.maxLength = 300;
          ta.placeholder = 'Ваша заметка к этому отрывку…';
          ta.value = item.note;
          ta.dataset.noteInput = item.id;
          ta.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              editingNoteId = null;
              updateNote(item.id, ta.value);
            }
          });

          const edRow = document.createElement('div');
          edRow.className = 'bm-note-editor__btns';

          const saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'btn btn--primary bm-mini-btn';
          saveBtn.textContent = 'Сохранить';
          saveBtn.addEventListener('click', () => {
            editingNoteId = null;
            updateNote(item.id, ta.value);
          });

          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn bm-mini-btn';
          cancelBtn.textContent = 'Отмена';
          cancelBtn.addEventListener('click', () => {
            editingNoteId = null;
            renderDialog();
          });

          edRow.append(cancelBtn, saveBtn);
          editor.append(ta, edRow);
          card.appendChild(editor);
        } else if (item.note) {
          const noteEl = document.createElement('div');
          noteEl.className = 'bm-card__note';
          noteEl.textContent = item.note;
          noteEl.title = 'Нажмите, чтобы изменить заметку';
          noteEl.addEventListener('click', () => {
            editingNoteId = item.id;
            renderDialog();
            dialog.querySelector(`[data-note-input="${item.id}"]`)?.focus();
          });
          card.appendChild(noteEl);
        }

        // Action row (hidden while inline note editor is active to avoid redundant controls)
        if (editingNoteId !== item.id) {
          const actions = document.createElement('div');
          actions.className = 'bm-card__actions';

          const leftActs = document.createElement('div');
          leftActs.className = 'bm-card__act-group';

          const goBtn = document.createElement('button');
          goBtn.type = 'button';
          goBtn.className = 'bm-act-btn is-primary';
          goBtn.textContent = 'Перейти →';
          goBtn.addEventListener('click', () => {
            editingNoteId = null;
            dialog.close();
            onJumpHandler?.(item.chapterId, item.blockIndex);
          });

          const cpBtn = document.createElement('button');
          cpBtn.type = 'button';
          cpBtn.className = 'bm-act-btn';
          cpBtn.textContent = 'Копировать';
          cpBtn.addEventListener('click', () => copyText(item.quote));

          const ntBtn = document.createElement('button');
          ntBtn.type = 'button';
          ntBtn.className = 'bm-act-btn';
          ntBtn.textContent = item.note ? 'Заметка ✎' : '+ Заметка';
          ntBtn.addEventListener('click', () => {
            editingNoteId = item.id;
            renderDialog();
            dialog.querySelector(`[data-note-input="${item.id}"]`)?.focus();
          });

          leftActs.append(goBtn, cpBtn, ntBtn);

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'bm-act-btn is-danger';
          delBtn.textContent = 'Удалить';
          delBtn.addEventListener('click', () => removeBookmarkById(item.id));

          actions.append(leftActs, delBtn);
          card.appendChild(actions);
        }
        listWrap.appendChild(card);
      }
    }

    wrap.appendChild(listWrap);

    const hint = document.createElement('div');
    hint.className = 'bm-modal__hint';
    hint.innerHTML = 'Совет: наведите на абзац для быстрого клика, выделите цитату, удерживайте абзац на телефоне или нажмите <kbd>B</kbd>.';
    wrap.appendChild(hint);

    dialog.appendChild(wrap);
  }

  function scrollToBlock(blockIndex) {
    const blocks = getProseBlocks();
    const target = blocks[blockIndex];
    if (!target) return;
    target.scrollIntoView({
      behavior: document.body.classList.contains('no-anim') ? 'instant' : 'smooth',
      block: 'center',
    });
    target.classList.remove('bookmark-flash');
    void target.offsetWidth;
    target.classList.add('bookmark-flash');
    setTimeout(() => target.classList.remove('bookmark-flash'), 1700);
  }

  function initBookmarks({ getCurrentChapter, getManifest, onJump, onTocRefresh } = {}) {
    getCurrentChapterFn = getCurrentChapter;
    getManifestFn = getManifest;
    onJumpHandler = onJump;
    onTocRefreshHandler = onTocRefresh;

    items = load();
    syncBookmarkHeader();

    const dialog = document.getElementById('bookmarks-dialog');
    const openBtn = document.getElementById('open-bookmarks-btn');
    const mainEl = document.getElementById('main-content');

    openBtn?.addEventListener('click', () => openDialog());
    dialog?.addEventListener('click', (e) => {
      if (e.target === dialog) {
        editingNoteId = null;
        dialog.close();
      }
    });

    // Selection toolbar (desktop + touch)
    let selTimer = 0;
    document.addEventListener('mouseup', () => {
      clearTimeout(selTimer);
      selTimer = setTimeout(updateToolbar, 15);
    });
    document.addEventListener('selectionchange', () => {
      clearTimeout(selTimer);
      const txt = window.getSelection()?.toString().trim();
      if (!txt) hideToolbar();
      else selTimer = setTimeout(updateToolbar, 180);
    });
    window.addEventListener('scroll', hideToolbar, { passive: true });

    // Mobile long-press to toggle paragraph bookmark (scroll-safe)
    let pressTimer = 0;
    let startX = 0;
    let startY = 0;
    mainEl?.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || !getCurrentChapterFn?.()) return;
      const block = e.target.closest?.('[data-reader-block]');
      if (!block || e.target.closest('.p-bm-btn, .p-bm-pill, a, button')) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        if (window.getSelection()?.toString().trim()) return;
        navigator.vibrate?.(12);
        toggleParagraphBookmark(block, Number(block.dataset.readerBlock));
      }, 480);
    }, { passive: true });

    mainEl?.addEventListener('touchmove', (e) => {
      if (!pressTimer || !e.touches.length) return;
      if (Math.hypot(e.touches[0].clientX - startX, e.touches[0].clientY - startY) > 10) {
        clearTimeout(pressTimer);
        pressTimer = 0;
      }
    }, { passive: true });

    const cancelPress = () => { clearTimeout(pressTimer); pressTimer = 0; };
    mainEl?.addEventListener('touchend', cancelPress, { passive: true });
    mainEl?.addEventListener('touchcancel', cancelPress, { passive: true });

    // Hotkey `B` (or Russian `И` on same physical KeyB!) to bookmark current reading spot
    document.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyB' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (document.querySelector('dialog[open]') || !getCurrentChapterFn?.()) return;
      e.preventDefault();
      bookmarkCurrentReadingSpot();
    });

    // Cross-tab sync
    window.addEventListener('storage', (e) => {
      if (e.key === KEY) {
        items = load();
        syncParagraphVisuals();
        renderDialogIfOpen();
        onTocRefreshHandler?.();
      }
    });
  }

  global.BunkoReader = global.BunkoReader || {};
  global.BunkoReader.initBookmarks = initBookmarks;
  global.BunkoReader.indexBookmarkBlocks = indexBlocks;
  global.BunkoReader.scrollToBookmarkBlock = scrollToBlock;
  global.BunkoReader.getChapterBookmarkCount = getChapterBookmarkCount;
  global.BunkoReader.syncBookmarkHeader = syncBookmarkHeader;
})(window);
