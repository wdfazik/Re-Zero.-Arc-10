/**
 * Paragraph bookmarks & text selection copy/bookmark toolbar for Bunko Edition.
 */
(function (global) {
  'use strict';

  const KEY = 'rezero-bookmarks-v1';
  let items = [];
  let toolbar = null;
  let onJumpHandler = null;
  let getCurrentChapterFn = null;

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(raw)
        ? raw.filter((x) => x && typeof x.id === 'string' && typeof x.chapterId === 'string' && Number.isInteger(x.blockIndex) && typeof x.quote === 'string')
        : [];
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

  function updateBadge() {
    const badge = document.getElementById('bm-count-badge');
    if (!badge) return;
    badge.hidden = items.length === 0;
    badge.textContent = String(items.length);
  }

  function getProseBlocks() {
    const prose = document.getElementById('bunko-prose');
    if (!prose) return [];
    return Array.from(prose.querySelectorAll('p, .dialogue-block'));
  }

  function indexBlocks() {
    getProseBlocks().forEach((el, i) => {
      el.dataset.readerBlock = String(i);
    });
  }

  function addBookmark(quote, blockIndex) {
    const ch = getCurrentChapterFn?.();
    if (!ch || blockIndex < 0) return;
    const clean = quote.trim().slice(0, 420);
    if (!clean) return;
    if (items.some((x) => x.chapterId === ch.id && x.blockIndex === blockIndex && x.quote === clean)) {
      global.BunkoReader.showToast?.('Такая закладка уже есть');
      return;
    }
    items.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chapterId: ch.id,
      chapterTitle: `${ch.number} · ${ch.cardTitle}`,
      blockIndex,
      quote: clean,
      createdAt: new Date().toISOString(),
    });
    if (save()) {
      updateBadge();
      renderDialog();
      global.BunkoReader.showToast?.('Закладка добавлена');
    }
  }

  function removeBookmark(id) {
    items = items.filter((x) => x.id !== id);
    save();
    updateBadge();
    renderDialog();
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
      const txt = window.getSelection()?.toString().trim();
      if (txt) copyText(txt);
      hideToolbar();
    });

    const bmBtn = document.createElement('button');
    bmBtn.type = 'button';
    bmBtn.textContent = 'В закладки';
    bmBtn.addEventListener('click', () => {
      const sel = window.getSelection();
      const txt = sel?.toString().trim();
      const node = sel?.anchorNode;
      const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      const block = el?.closest('[data-reader-block]');
      if (txt && block) addBookmark(txt, Number(block.dataset.readerBlock));
      hideToolbar();
    });

    toolbar.append(copyBtn, bmBtn);
    toolbar.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.appendChild(toolbar);
  }

  function hideToolbar() {
    if (toolbar) toolbar.classList.remove('visible');
  }

  function updateToolbar() {
    const sel = window.getSelection();
    const txt = sel?.toString().trim();
    const prose = document.getElementById('bunko-prose');
    if (!txt || !sel.rangeCount || !prose || !getCurrentChapterFn?.()) {
      hideToolbar();
      return;
    }
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el || !prose.contains(el) || !el.closest('[data-reader-block]')) {
      hideToolbar();
      return;
    }
    ensureToolbar();
    const rect = range.getBoundingClientRect();
    toolbar.style.top = `${Math.max(10, rect.top - 48)}px`;
    toolbar.style.left = `${Math.min(Math.max(10, rect.left + rect.width / 2 - 105), window.innerWidth - 220)}px`;
    toolbar.classList.add('visible');
  }

  function renderDialog() {
    const dialog = document.getElementById('bookmarks-dialog');
    if (!dialog) return;

    dialog.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'bm-wrap';

    const head = document.createElement('div');
    head.className = 'settings__head';
    const h2 = document.createElement('h2');
    h2.id = 'bookmarks-title';
    h2.textContent = 'Закладки';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'icon-close-btn';
    close.setAttribute('aria-label', 'Закрыть закладки');
    close.textContent = '×';
    close.addEventListener('click', () => dialog.close());
    head.append(h2, close);
    wrap.appendChild(head);

    const list = document.createElement('div');
    list.className = 'bm-list';

    if (!items.length) {
      const empty = document.createElement('p');
      empty.style.cssText = 'color:var(--ink-muted);font-size:14px;line-height:1.6;';
      empty.textContent = 'Закладок пока нет. Выделите любой фрагмент текста в главе или дважды кликните по абзацу, чтобы сохранить место.';
      list.appendChild(empty);
    } else {
      for (const item of items) {
        const card = document.createElement('div');
        card.className = 'bm-item';

        const chLabel = document.createElement('div');
        chLabel.className = 'bm-item__ch';
        chLabel.textContent = item.chapterTitle || item.chapterId;

        const quote = document.createElement('div');
        quote.className = 'bm-item__quote';
        quote.textContent = item.quote.length > 210 ? `${item.quote.slice(0, 207)}…` : item.quote;

        const actions = document.createElement('div');
        actions.className = 'bm-item__actions';

        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'bm-link-btn';
        go.textContent = 'Перейти к отрывку →';
        go.addEventListener('click', () => {
          dialog.close();
          onJumpHandler?.(item.chapterId, item.blockIndex);
        });

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'bm-del-btn';
        del.textContent = 'Удалить';
        del.addEventListener('click', () => removeBookmark(item.id));

        actions.append(go, del);
        card.append(chLabel, quote, actions);
        list.appendChild(card);
      }
    }

    wrap.appendChild(list);
    dialog.appendChild(wrap);
  }

  function scrollToBlock(blockIndex) {
    const blocks = getProseBlocks();
    const target = blocks[blockIndex];
    if (!target) return;
    target.scrollIntoView({ behavior: document.body.classList.contains('no-anim') ? 'instant' : 'smooth', block: 'center' });
    target.classList.add('bookmark-flash');
    setTimeout(() => target.classList.remove('bookmark-flash'), 1600);
  }

  function initBookmarks({ getCurrentChapter, onJump } = {}) {
    getCurrentChapterFn = getCurrentChapter;
    onJumpHandler = onJump;
    items = load();
    updateBadge();

    const dialog = document.getElementById('bookmarks-dialog');
    const openBtn = document.getElementById('open-bookmarks-btn');

    openBtn?.addEventListener('click', () => {
      renderDialog();
      dialog?.showModal();
    });

    dialog?.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });

    document.addEventListener('mouseup', () => setTimeout(updateToolbar, 10));
    document.addEventListener('selectionchange', () => {
      if (!window.getSelection()?.toString().trim()) hideToolbar();
    });
    window.addEventListener('scroll', hideToolbar, { passive: true });

    document.getElementById('main-content')?.addEventListener('dblclick', (e) => {
      const prose = document.getElementById('bunko-prose');
      if (!prose || !getCurrentChapterFn?.()) return;
      const block = e.target.closest?.('[data-reader-block]');
      if (!block || !prose.contains(block)) return;
      const txt = block.innerText?.trim();
      if (txt) addBookmark(txt, Number(block.dataset.readerBlock));
    });
  }

  global.BunkoReader = global.BunkoReader || {};
  global.BunkoReader.initBookmarks = initBookmarks;
  global.BunkoReader.indexBookmarkBlocks = indexBlocks;
  global.BunkoReader.scrollToBookmarkBlock = scrollToBlock;
})(window);
