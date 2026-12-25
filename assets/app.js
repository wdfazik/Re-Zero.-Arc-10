/**
 * Main SPA router, Bunko bookshelf TOC, reader, quick-jump drawer,
 * and Illustration Gallery for Re:Zero Arc 10 — Bunko Edition.
 * Works identically on https:// (GitHub Pages) and direct file:/// double-click.
 */
(function (global) {
  'use strict';

  const {
    renderChapterMarkdown,
    extractChapterIllustrations,
    initEffects,
    observeReveals,
    setAnimationsEnabled,
    initSettings,
    readStorage,
    writeStorage,
    initBookmarks,
    indexBookmarkBlocks,
    scrollToBookmarkBlock,
  } = global.BunkoReader;

  const PROGRESS_KEY = 'rezero-reading-progress';
  const IS_FILE_PROTOCOL = window.location.protocol === 'file:';

  let manifest = null;
  const chaptersById = new Map();
  const chapterCache = new Map();
  const pendingLoads = new Map();

  let currentChapterId = null;
  let selectedPhaseId = null;
  let tocSearchQuery = '';
  let renderToken = 0;
  let toastTimer = null;

  // Gallery state
  const galleryChapterResults = new Map();
  let galleryItems = [];
  let galleryLoaded = false;
  let galleryLoadPromise = null;
  let galleryActiveIndex = 0;
  let galleryPhaseFilter = 'all';
  let gallerySearchQuery = '';

  const mainEl = document.getElementById('main-content');
  const headerTitleEl = document.getElementById('header-title');
  const homeLinkEl = document.getElementById('header-home-link');
  const spineEl = document.getElementById('tategaki-spine');
  const drawerOpenBtn = document.getElementById('drawer-open-btn');
  const drawerCloseBtn = document.getElementById('drawer-close-btn');
  const drawerEl = document.getElementById('chapter-drawer');
  const drawerBackdrop = document.getElementById('chapter-drawer-backdrop');
  const drawerSearchEl = document.getElementById('drawer-search');
  const drawerListEl = document.getElementById('chapter-drawer-list');
  const lightboxDialog = document.getElementById('lightbox-dialog');
  const lightboxImg = document.getElementById('lightbox-img');

  global.REZERO_REGISTER_CHAPTER = function registerChapter(chapterId, markdownText) {
    chapterCache.set(chapterId, markdownText);
    const pending = pendingLoads.get(chapterId);
    if (pending) {
      pending.resolve(markdownText);
      pendingLoads.delete(chapterId);
    }
  };

  function showToast(message, { actionLabel, onAction, duration = 2600 } = {}) {
    const el = document.getElementById('site-toast');
    if (!el) return;

    // Keep toast inside an open modal <dialog> so showModal() inertness never blocks Undo clicks
    const host = document.querySelector('dialog[open]') || document.body;
    if (el.parentElement !== host) {
      try { if (typeof el.hidePopover === 'function' && el.matches(':popover-open')) el.hidePopover(); } catch {}
      host.appendChild(el);
    }

    el.innerHTML = '';
    const textSpan = document.createElement('span');
    textSpan.textContent = message;
    el.appendChild(textSpan);

    const hideToast = () => {
      el.classList.remove('visible');
      try { if (typeof el.hidePopover === 'function' && el.matches(':popover-open')) el.hidePopover(); } catch {}
      if (el.parentElement !== document.body && !document.querySelector('dialog[open]')) {
        document.body.appendChild(el);
      }
    };

    if (actionLabel && typeof onAction === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'site-toast__action';
      btn.textContent = actionLabel;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        clearTimeout(toastTimer);
        hideToast();
        onAction();
      });
      el.appendChild(btn);
      duration = Math.max(duration, 4800);
    }

    try {
      if (typeof el.showPopover === 'function') {
        if (el.matches(':popover-open')) el.hidePopover();
        el.showPopover();
      }
    } catch {}
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, duration);
  }
  global.BunkoReader.showToast = showToast;

  function loadProgress() {
    const raw = readStorage(PROGRESS_KEY);
    if (!raw) return { lastChapter: null, visited: [] };
    try {
      const data = JSON.parse(raw);
      return {
        lastChapter: typeof data.lastChapter === 'string' ? data.lastChapter : null,
        visited: Array.isArray(data.visited) ? data.visited : [],
      };
    } catch {
      return { lastChapter: null, visited: [] };
    }
  }

  function recordVisit(chapterId) {
    const p = loadProgress();
    const set = new Set(p.visited);
    set.add(chapterId);
    writeStorage(PROGRESS_KEY, JSON.stringify({ lastChapter: chapterId, visited: Array.from(set) }));
  }

  function plural(n, one, few, many) {
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function estimateMinutes(markdownText) {
    const words = markdownText
      .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/\{[a-z-]+:([^}]+)\}/g, '$1')
      .replace(/[@#:>*_`\-—]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    return Math.max(1, Math.round(words / 210));
  }

  function getRouteChapterId() {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('chapter');
    if (q) return q.trim().toLowerCase();
    const hash = window.location.hash.replace(/^#/, '').trim();
    const hp = new URLSearchParams(hash);
    const h = hp.get('chapter');
    if (h) return h.trim().toLowerCase();
    if (/^10-[a-z0-9-]+$/i.test(hash)) return hash.toLowerCase();
    return null;
  }

  function getRouteIllustrationIndex() {
    const params = new URLSearchParams(window.location.search);
    const val = params.get('illustration')
      || new URLSearchParams(window.location.hash.replace(/^#/, '')).get('illustration');
    if (!val || !/^\d+$/.test(val)) return null;
    const n = Number(val);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  function buildChapterHref(chapterId, illustrationIndex = null) {
    if (!chapterId) return IS_FILE_PROTOCOL ? '#toc' : 'index.html';
    const suffix = illustrationIndex ? `&illustration=${illustrationIndex}` : '';
    return IS_FILE_PROTOCOL
      ? `#chapter=${encodeURIComponent(chapterId)}${suffix}`
      : `?chapter=${encodeURIComponent(chapterId)}${suffix}`;
  }

  function navigateTo(chapterId, { illustrationIndex = null, bookmarkBlock = null } = {}) {
    const safeIll = Number.isInteger(illustrationIndex) && illustrationIndex > 0 ? illustrationIndex : null;
    if (IS_FILE_PROTOCOL) {
      const target = chapterId
        ? `#chapter=${encodeURIComponent(chapterId)}${safeIll ? `&illustration=${safeIll}` : ''}`
        : '#toc';
      if (window.location.hash !== target) {
        window.location.hash = target;
      } else {
        renderRoute(chapterId, { bookmarkBlock });
      }
      if (bookmarkBlock != null) {
        pendingBookmarkJump = { chapterId, blockIndex: bookmarkBlock };
      }
      return;
    }

    const url = chapterId
      ? `?chapter=${encodeURIComponent(chapterId)}${safeIll ? `&illustration=${safeIll}` : ''}`
      : './';
    try {
      window.history.pushState({ chapterId }, '', url);
    } catch {
      window.location.hash = chapterId ? `chapter=${encodeURIComponent(chapterId)}` : 'toc';
    }
    renderRoute(chapterId, { bookmarkBlock });
  }

  let pendingBookmarkJump = null;

  function handleLinkClick(event, chapterId) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    navigateTo(chapterId);
  }

  function loadChapterMarkdown(chapterId) {
    if (chapterCache.has(chapterId)) return Promise.resolve(chapterCache.get(chapterId));
    if (pendingLoads.has(chapterId)) return pendingLoads.get(chapterId).promise;

    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    pendingLoads.set(chapterId, { promise, resolve: resolveFn, reject: rejectFn });

    const script = document.createElement('script');
    const cacheBust = IS_FILE_PROTOCOL ? '' : '?v=2';
    script.src = `data/chapters/${encodeURIComponent(chapterId)}.js${cacheBust}`;
    script.async = true;
    script.onload = () => {
      script.remove();
      if (!chapterCache.has(chapterId) && pendingLoads.has(chapterId)) {
        pendingLoads.delete(chapterId);
        rejectFn(new Error('Глава не зарегистрировала текст'));
      }
    };
    script.onerror = () => {
      script.remove();
      if (pendingLoads.has(chapterId)) {
        pendingLoads.delete(chapterId);
        rejectFn(new Error(`Не удалось загрузить data/chapters/${chapterId}.js`));
      }
    };
    document.head.appendChild(script);
    return promise;
  }

  function prefetchNext(chapterId) {
    const idx = manifest.chapters.findIndex((c) => c.id === chapterId);
    if (idx === -1 || idx + 1 >= manifest.chapters.length) return;
    const nextId = manifest.chapters[idx + 1].id;
    if (chapterCache.has(nextId)) return;
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 1200));
    idle(() => loadChapterMarkdown(nextId).catch(() => {}));
  }

  /* ==========================================================================
     QUICK-JUMP CHAPTER DRAWER
     ========================================================================== */
  function toggleDrawer(open) {
    drawerEl?.classList.toggle('open', open);
    drawerBackdrop?.classList.toggle('open', open);
    drawerEl?.setAttribute('aria-hidden', String(!open));
    if (open) {
      renderDrawerList();
      drawerSearchEl?.focus();
    }
  }

  function renderDrawerList() {
    if (!drawerListEl || !manifest) return;
    const prog = loadProgress();
    const visited = new Set(prog.visited);
    const q = (drawerSearchEl?.value || '').trim().toLocaleLowerCase('ru');
    const frag = document.createDocumentFragment();

    for (const phase of manifest.phases) {
      const chs = manifest.chapters.filter((c) => {
        if (c.phaseId !== phase.id) return false;
        if (!q) return true;
        return `${c.number} ${c.cardTitle} ${c.volume}`.toLocaleLowerCase('ru').includes(q);
      });
      if (!chs.length) continue;

      const label = document.createElement('div');
      label.className = 'drawer-vol-label';
      label.textContent = `${phase.volume} · ${phase.title}`;
      frag.appendChild(label);

      for (const ch of chs) {
        const a = document.createElement('a');
        a.className = 'drawer-ch-link' + (ch.id === currentChapterId ? ' is-current' : '');
        a.href = buildChapterHref(ch.id);

        const left = document.createElement('span');
        left.className = 'drawer-ch-link__left';
        const num = document.createElement('span');
        num.className = 'drawer-ch-link__num';
        num.textContent = ch.number;
        const name = document.createElement('span');
        name.className = 'drawer-ch-link__name';
        name.textContent = ch.cardTitle;
        left.append(num, name);
        a.appendChild(left);

        if (visited.has(ch.id)) {
          const done = document.createElement('span');
          done.className = 'drawer-ch-link__done';
          done.textContent = '✓';
          done.title = 'Прочитано';
          a.appendChild(done);
        }

        a.addEventListener('click', (e) => {
          e.preventDefault();
          toggleDrawer(false);
          navigateTo(ch.id);
        });
        frag.appendChild(a);
      }
    }

    drawerListEl.replaceChildren(frag);
  }

  /* ==========================================================================
     BUNKO BOOKSHELF TOC (Russian-clear badges & labels)
     ========================================================================== */
  function renderTocView() {
    currentChapterId = null;
    document.body.classList.remove('mode-reader');
    document.body.classList.add('mode-toc');
    if (drawerOpenBtn) drawerOpenBtn.hidden = true;

    const { arc, phases, chapters } = manifest;
    document.title = `Re:Zero — ${arc.number} · ${arc.title}`;
    if (headerTitleEl) headerTitleEl.textContent = arc.title;
    if (spineEl) spineEl.textContent = `${arc.kanjiCompact}・第十章`;

    const prog = loadProgress();
    const visited = new Set(prog.visited);
    const total = chapters.length;
    const readTotal = chapters.filter((c) => visited.has(c.id)).length;
    const readPct = total ? Math.round((readTotal / total) * 100) : 0;

    if (!selectedPhaseId) {
      const lastCh = prog.lastChapter ? chaptersById.get(prog.lastChapter) : null;
      selectedPhaseId = lastCh ? lastCh.phaseId : phases[phases.length - 1].id;
    }

    const resumeCh = (prog.lastChapter && chaptersById.get(prog.lastChapter)) || chapters[0];

    const sheet = document.createElement('div');
    sheet.className = 'bunko-sheet view-enter';

    // Hero
    const hero = document.createElement('section');
    hero.className = 'bunko-hero';
    hero.innerHTML = `
      <div>
        <div class="bunko-series">${arc.series} · ${arc.number}</div>
        <h1 class="bunko-title">${arc.title}</h1>
        <div class="bunko-tagline">${arc.tagline}</div>
        <p class="bunko-synopsis">${arc.synopsis}</p>
      </div>
      <div class="bunko-hero-kanji" aria-hidden="true">${arc.kanjiCompact}</div>
    `;
    sheet.appendChild(hero);

    // Status strip: Continue Reading + Overall Arc Progress
    const strip = document.createElement('section');
    strip.className = 'toc-status-strip';

    const resumeLink = document.createElement('a');
    resumeLink.className = 'resume-banner';
    resumeLink.href = buildChapterHref(resumeCh.id);
    resumeLink.innerHTML = `
      <div>
        <div class="resume-banner__kicker">${prog.lastChapter ? 'Продолжить чтение' : 'Начать чтение'}</div>
        <div class="resume-banner__title">${resumeCh.volume} · ${resumeCh.number} — ${resumeCh.cardTitle}</div>
      </div>
      <span class="resume-banner__cta">${prog.lastChapter ? 'Открыть →' : 'Читать →'}</span>
    `;
    resumeLink.addEventListener('click', (e) => handleLinkClick(e, resumeCh.id));

    const progCard = document.createElement('div');
    progCard.className = 'arc-progress-card';
    progCard.innerHTML = `
      <div class="arc-progress-top">
        <span>Прогресс по арке</span>
        <strong>${readTotal} из ${total} (${readPct}%)</strong>
      </div>
      <div class="progress-track"><span class="progress-track__fill" style="width:${readPct}%"></span></div>
      <div style="font-size:12px;color:var(--ink-muted);">${arc.volumesTag}</div>
    `;
    strip.append(resumeLink, progCard);
    sheet.appendChild(strip);

    // Bookshelf header
    const shelfHead = document.createElement('div');
    shelfHead.className = 'shelf-head';
    const shelfH2 = document.createElement('h2');
    shelfH2.textContent = 'Тома арки';
    const shelfActions = document.createElement('div');
    shelfActions.className = 'shelf-actions';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'chip-btn' + (selectedPhaseId === 'all' ? ' active' : '');
    allBtn.textContent = `Все главы (${total})`;

    const galBtn = document.createElement('button');
    galBtn.type = 'button';
    galBtn.className = 'chip-btn';
    galBtn.textContent = 'Галерея иллюстраций';
    galBtn.addEventListener('click', openGallery);

    shelfActions.append(allBtn, galBtn);
    shelfHead.append(shelfH2, shelfActions);
    sheet.appendChild(shelfHead);

    // 4 Bookshelf Volume Cards
    const shelfGrid = document.createElement('div');
    shelfGrid.className = 'shelf-grid';
    sheet.appendChild(shelfGrid);

    // Chapter toolbar
    const volToolbar = document.createElement('div');
    volToolbar.className = 'vol-toolbar';
    const volTitle = document.createElement('h3');
    const volRight = document.createElement('div');
    volRight.className = 'vol-toolbar__right';
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'bunko-input';
    searchInput.placeholder = 'Поиск по номеру или названию…';
    searchInput.value = tocSearchQuery;
    volRight.appendChild(searchInput);
    volToolbar.append(volTitle, volRight);
    sheet.appendChild(volToolbar);

    // Chapter list
    const listGrid = document.createElement('div');
    listGrid.className = 'bunko-list';
    sheet.appendChild(listGrid);

    function renderShelf() {
      const frag = document.createDocumentFragment();
      for (const phase of phases) {
        const chs = chapters.filter((c) => c.phaseId === phase.id);
        const doneCount = chs.filter((c) => visited.has(c.id)).length;
        const pct = chs.length ? Math.round((doneCount / chs.length) * 100) : 0;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'volume-book' + (selectedPhaseId === phase.id ? ' selected' : '');
        btn.innerHTML = `
          <div>
            <div class="book-vol-num">${phase.volume}</div>
            <div class="book-vol-name">${phase.title}</div>
            ${doneCount === chs.length && chs.length > 0 ? '<span class="book-vol-complete">✓ Том прочитан</span>' : ''}
          </div>
          <div class="book-obi">
            <span>Прочитано ${doneCount} из ${chs.length}</span>
            <div class="obi-bar"><span style="width:${pct}%"></span></div>
          </div>
        `;
        btn.addEventListener('click', () => {
          selectedPhaseId = phase.id;
          renderShelf();
          renderChapters(true);
        });
        frag.appendChild(btn);
      }
      shelfGrid.replaceChildren(frag);
      allBtn.classList.toggle('active', selectedPhaseId === 'all');
    }

    function renderChapters(animate = false) {
      const q = tocSearchQuery.trim().toLocaleLowerCase('ru');
      const phaseObj = phases.find((p) => p.id === selectedPhaseId);
      volTitle.textContent = q
        ? `Поиск: «${tocSearchQuery.trim()}»`
        : (phaseObj ? `${phaseObj.volume} · ${phaseObj.title}` : `Все главы арки (${total})`);

      const filtered = chapters.filter((c) => {
        if (!q && selectedPhaseId !== 'all' && c.phaseId !== selectedPhaseId) return false;
        if (!q) return true;
        return `${c.number} ${c.cardTitle} ${c.headerTitle} ${c.kanji} ${c.volume}`.toLocaleLowerCase('ru').includes(q);
      });

      const frag = document.createDocumentFragment();
      if (!filtered.length) {
        const empty = document.createElement('p');
        empty.className = 'empty-state';
        empty.textContent = 'По этому запросу главы не найдены.';
        frag.appendChild(empty);
      } else {
        filtered.forEach((ch, idx) => {
          const isPrologue = ch.badge === 'P' || ch.number.toLowerCase().startsWith('пролог');
          const isInterlude = ch.badge === 'I' || ch.number.toLowerCase().startsWith('интерлюдия');
          const isRead = visited.has(ch.id);

          const a = document.createElement('a');
          a.className = 'bunko-ch'
            + (isPrologue ? ' is-prologue' : '')
            + (isInterlude ? ' is-interlude' : '')
            + (isRead ? ' is-visited' : '');
          a.style.setProperty('--i', String(idx));
          a.href = buildChapterHref(ch.id);

          const top = document.createElement('div');
          top.className = 'bunko-ch__top';

          const badges = document.createElement('div');
          badges.className = 'bunko-ch__badges';

          const numPill = document.createElement('span');
          numPill.className = 'ch-pill ch-pill--num';
          numPill.textContent = ch.number;
          badges.appendChild(numPill);

          if (selectedPhaseId === 'all' || q) {
            const volPill = document.createElement('span');
            volPill.className = 'ch-pill ch-pill--vol';
            volPill.textContent = ch.volume;
            badges.appendChild(volPill);
          }

          const bmCount = global.BunkoReader.getChapterBookmarkCount?.(ch.id) || 0;
          if (bmCount > 0) {
            const bmPill = document.createElement('span');
            bmPill.className = 'ch-pill ch-pill--bm';
            bmPill.title = `Закладок в главе: ${bmCount}`;
            bmPill.textContent = `Закладок: ${bmCount}`;
            badges.appendChild(bmPill);
          }

          const status = document.createElement('span');
          status.className = 'ch-status';
          status.textContent = isRead ? '✓ Прочитано' : 'Читать →';

          top.append(badges, status);

          const title = document.createElement('div');
          title.className = 'bunko-ch__title';
          title.textContent = ch.cardTitle;

          const kanji = document.createElement('div');
          kanji.className = 'bunko-ch__kanji';
          kanji.textContent = ch.kanji;

          a.append(top, title, kanji);
          a.addEventListener('click', (e) => handleLinkClick(e, ch.id));
          frag.appendChild(a);
        });
      }

      listGrid.classList.remove('is-animating');
      listGrid.replaceChildren(frag);
      if (animate) {
        void listGrid.offsetWidth;
        listGrid.classList.add('is-animating');
      }
    }

    allBtn.addEventListener('click', () => {
      selectedPhaseId = 'all';
      renderShelf();
      renderChapters(true);
    });

    searchInput.addEventListener('input', () => {
      tocSearchQuery = searchInput.value;
      renderChapters(false);
    });

    mainEl.replaceChildren(sheet);
    renderShelf();
    renderChapters(true);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  /* ==========================================================================
     BUNKO CHAPTER READER
     ========================================================================== */
  async function renderChapterView(chapterId, { bookmarkBlock = null } = {}) {
    const token = ++renderToken;
    const ch = chaptersById.get(chapterId);
    if (!ch) {
      renderTocView();
      return;
    }

    currentChapterId = chapterId;
    selectedPhaseId = ch.phaseId;
    document.body.classList.remove('mode-toc');
    document.body.classList.add('mode-reader');
    if (drawerOpenBtn) drawerOpenBtn.hidden = false;

    document.title = `${ch.number}: ${ch.cardTitle} — Re:Zero · Арка 10`;
    if (headerTitleEl) headerTitleEl.textContent = `${ch.number} · ${ch.headerTitle}`;
    if (spineEl) spineEl.textContent = `${ch.kanji}・${manifest.arc.kanjiCompact}`;

    mainEl.innerHTML = `<div class="reader-paper loading-sheet"><p class="loading-note">Загрузка: ${ch.number}…</p></div>`;
    window.scrollTo({ top: 0, behavior: 'instant' });

    try {
      const mdText = await loadChapterMarkdown(chapterId);
      if (token !== renderToken) return;

      recordVisit(chapterId);
      const mins = estimateMinutes(mdText);
      const contentFrag = renderChapterMarkdown(mdText, chapterId);

      const idx = manifest.chapters.findIndex((c) => c.id === chapterId);
      const prev = idx > 0 ? manifest.chapters[idx - 1] : null;
      const next = idx + 1 < manifest.chapters.length ? manifest.chapters[idx + 1] : null;

      const article = document.createElement('article');
      article.className = 'reader-paper view-enter';

      const head = document.createElement('header');
      head.className = 'reader-head';
      head.innerHTML = `
        <div class="reader-meta-line">
          <span>${ch.volume}</span>
          <span>·</span>
          <span>${ch.number}</span>
          <span>·</span>
          <span>~${mins} ${plural(mins, 'минута', 'минуты', 'минут')} чтения</span>
        </div>
        <h1 class="reader-h1">${ch.headerTitle}</h1>
        <div class="reader-kanji">${ch.kanji}</div>
      `;

      const prose = document.createElement('div');
      prose.className = 'bunko-prose';
      prose.id = 'bunko-prose';
      prose.appendChild(contentFrag);

      // Attach zoom lightbox to chapter illustrations
      prose.querySelectorAll('.chapter-illustration img').forEach((img) => {
        img.addEventListener('click', () => {
          if (!lightboxDialog || !lightboxImg) return;
          lightboxImg.src = img.src;
          lightboxImg.alt = 'Иллюстрация';
          lightboxDialog.showModal();
        });
      });

      // Russian-clear chapter ending block
      const endBlock = document.createElement('div');
      endBlock.className = 'chapter-end-block reveal';
      endBlock.innerHTML = `
        <div class="chapter-end-block__rule">${ch.endLabel || 'Конец главы'}</div>
        <div class="chapter-end-block__kanji">${ch.kanji}</div>
        <div class="chapter-end-block__meta">${manifest.arc.number} · ${ch.volume} · ${ch.number}</div>
      `;

      // Place chapter end block before translator notes if present
      const firstNote = prose.querySelector('.jp-minute');
      if (firstNote) {
        prose.insertBefore(endBlock, firstNote);
      } else {
        prose.appendChild(endBlock);
      }

      // Prev / Next chapter pager
      const pager = document.createElement('nav');
      pager.className = 'reader-pager';
      pager.setAttribute('aria-label', 'Навигация по главам');

      if (prev) {
        const pLink = document.createElement('a');
        pLink.className = 'pager-link';
        pLink.href = buildChapterHref(prev.id);
        pLink.innerHTML = `<span class="pager-link__dir">← Предыдущая</span><span class="pager-link__title">${prev.number}: ${prev.cardTitle}</span>`;
        pLink.addEventListener('click', (e) => handleLinkClick(e, prev.id));
        pager.appendChild(pLink);
      } else {
        pager.appendChild(document.createElement('div'));
      }

      if (next) {
        const nLink = document.createElement('a');
        nLink.className = 'pager-link pager-link--next';
        nLink.href = buildChapterHref(next.id);
        nLink.innerHTML = `<span class="pager-link__dir">Следующая →</span><span class="pager-link__title">${next.number}: ${next.cardTitle}</span>`;
        nLink.addEventListener('click', (e) => handleLinkClick(e, next.id));
        pager.appendChild(nLink);
      } else {
        pager.appendChild(document.createElement('div'));
      }

      const utilRow = document.createElement('div');
      utilRow.className = 'reader-utility-row';

      const tocBtn = document.createElement('a');
      tocBtn.className = 'btn';
      tocBtn.href = buildChapterHref(null);
      tocBtn.textContent = 'К полке томов';
      tocBtn.addEventListener('click', (e) => handleLinkClick(e, null));

      const galBtn = document.createElement('button');
      galBtn.type = 'button';
      galBtn.className = 'btn';
      galBtn.textContent = 'Галерея иллюстраций';
      galBtn.addEventListener('click', openGallery);

      utilRow.append(tocBtn, galBtn);

      article.append(head, prose, pager, utilRow);
      mainEl.replaceChildren(article);

      indexBookmarkBlocks();
      observeReveals(article);
      prefetchNext(chapterId);

      // Jump to illustration if requested from Gallery
      const illIndex = getRouteIllustrationIndex();
      if (illIndex) {
        const target = document.getElementById(`illustration-${chapterId}-${illIndex}`);
        if (target) {
          requestAnimationFrame(() => {
            target.scrollIntoView({ behavior: document.body.classList.contains('no-anim') ? 'instant' : 'smooth', block: 'center' });
            target.focus({ preventScroll: true });
            target.classList.add('illustration-target');
            setTimeout(() => target.classList.remove('illustration-target'), 1800);
          });
        }
      }

      // Jump to bookmarked paragraph if requested
      const jumpBlock = bookmarkBlock != null
        ? bookmarkBlock
        : (pendingBookmarkJump && pendingBookmarkJump.chapterId === chapterId ? pendingBookmarkJump.blockIndex : null);
      pendingBookmarkJump = null;
      if (jumpBlock != null) {
        requestAnimationFrame(() => scrollToBookmarkBlock(jumpBlock));
      }
    } catch (err) {
      mainEl.innerHTML = `<div class="reader-paper loading-sheet"><p class="loading-note">Ошибка загрузки: ${err.message}</p></div>`;
    }
  }

  /* ==========================================================================
     ILLUSTRATION GALLERY (Requirement 5 & 6 — NO code alt captions!)
     ========================================================================== */
  function buildGalleryDialog() {
    const dialog = document.getElementById('gallery-dialog');
    if (!dialog || dialog.dataset.ready) return dialog;
    dialog.dataset.ready = '1';

    dialog.innerHTML = `
      <div class="gallery-header">
        <div class="gallery-header__left">
          <button type="button" class="btn" id="gal-back-btn" hidden>← Назад</button>
          <h2 class="gallery-title" id="gallery-title">Галерея иллюстраций</h2>
        </div>
        <button type="button" class="icon-close-btn" id="gal-close-btn" aria-label="Закрыть галерею">×</button>
      </div>
      <div class="gallery-controls" id="gal-controls">
        <div class="shelf-actions" id="gal-phase-pills"></div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span class="gallery-status" id="gal-status">Загрузка…</span>
          <input type="search" class="bunko-input" id="gal-search" placeholder="Поиск по главе или тому…" style="width:210px;">
        </div>
      </div>
      <div class="gallery-grid" id="gal-grid"></div>
      <div class="gallery-viewer" id="gal-viewer" hidden>
        <button type="button" class="gallery-arrow" id="gal-prev" aria-label="Предыдущая иллюстрация">‹</button>
        <div class="gallery-stage">
          <img id="gal-full-img" alt="Иллюстрация">
          <div class="gallery-stage__bar">
            <span class="gallery-stage__meta" id="gal-meta"></span>
            <button type="button" class="btn btn--primary" id="gal-jump-btn">↗ Перейти к месту в главе</button>
          </div>
        </div>
        <button type="button" class="gallery-arrow" id="gal-next" aria-label="Следующая иллюстрация">›</button>
      </div>
    `;

    dialog.querySelector('#gal-close-btn').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

    const backBtn = dialog.querySelector('#gal-back-btn');
    const controlsEl = dialog.querySelector('#gal-controls');
    const gridEl = dialog.querySelector('#gal-grid');
    const viewerEl = dialog.querySelector('#gal-viewer');
    const fullImg = dialog.querySelector('#gal-full-img');
    const metaEl = dialog.querySelector('#gal-meta');
    const jumpBtn = dialog.querySelector('#gal-jump-btn');

    function showGrid() {
      viewerEl.hidden = true;
      gridEl.hidden = false;
      controlsEl.hidden = false;
      backBtn.hidden = true;
    }

    function showImage(index) {
      if (!galleryItems.length) return;
      galleryActiveIndex = (index + galleryItems.length) % galleryItems.length;
      const item = galleryItems[galleryActiveIndex];
      fullImg.src = item.url;
      fullImg.alt = `${item.chapterNumber} · ${item.chapterTitle}`;
      fullImg.classList.remove('img-anim');
      void fullImg.offsetWidth;
      fullImg.classList.add('img-anim');

      // Show ONLY chapter/volume info — never code alt descriptions!
      metaEl.textContent = `${galleryActiveIndex + 1} из ${galleryItems.length} · ${item.volume}, ${item.chapterNumber} — ${item.chapterTitle}`;
      gridEl.hidden = true;
      controlsEl.hidden = true;
      viewerEl.hidden = false;
      backBtn.hidden = false;
    }

    backBtn.addEventListener('click', showGrid);
    dialog.querySelector('#gal-prev').addEventListener('click', () => showImage(galleryActiveIndex - 1));
    dialog.querySelector('#gal-next').addEventListener('click', () => showImage(galleryActiveIndex + 1));

    jumpBtn.addEventListener('click', () => {
      const item = galleryItems[galleryActiveIndex];
      if (!item) return;
      dialog.close();
      navigateTo(item.chapterId, { illustrationIndex: item.index });
    });

    // Touch swipe inside gallery viewer
    let swipeStart = null;
    viewerEl.addEventListener('pointerdown', (e) => {
      swipeStart = e.pointerType === 'touch' && !e.target.closest('button') ? { x: e.clientX, y: e.clientY } : null;
    });
    viewerEl.addEventListener('pointerup', (e) => {
      if (!swipeStart) return;
      const dx = e.clientX - swipeStart.x;
      const dy = e.clientY - swipeStart.y;
      swipeStart = null;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        showImage(galleryActiveIndex + (dx < 0 ? 1 : -1));
      }
    });

    dialog.addEventListener('keydown', (e) => {
      if (viewerEl.hidden) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); showImage(galleryActiveIndex - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); showImage(galleryActiveIndex + 1); }
      else if (e.key === 'Backspace') { e.preventDefault(); showGrid(); }
      else if (e.key === 'Home') { e.preventDefault(); showImage(0); }
      else if (e.key === 'End') { e.preventDefault(); showImage(galleryItems.length - 1); }
    });

    dialog.querySelector('#gal-search').addEventListener('input', (e) => {
      gallerySearchQuery = e.target.value;
      renderGalleryGrid();
    });

    dialog._showGrid = showGrid;
    dialog._showImage = showImage;
    return dialog;
  }

  function renderGalleryPills() {
    const pillsWrap = document.getElementById('gal-phase-pills');
    if (!pillsWrap || !manifest) return;
    pillsWrap.innerHTML = '';

    const options = [{ id: 'all', label: 'Все тома' }, ...manifest.phases.map((p) => ({ id: p.id, label: p.volume }))];
    for (const opt of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn' + (galleryPhaseFilter === opt.id ? ' active' : '');
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        galleryPhaseFilter = opt.id;
        renderGalleryPills();
        renderGalleryGrid();
      });
      pillsWrap.appendChild(btn);
    }
  }

  function renderGalleryGrid() {
    const gridEl = document.getElementById('gal-grid');
    const statusEl = document.getElementById('gal-status');
    const dialog = document.getElementById('gallery-dialog');
    if (!gridEl) return;

    const q = gallerySearchQuery.trim().toLocaleLowerCase('ru');
    const filtered = galleryItems
      .map((item, globalIdx) => ({ item, globalIdx }))
      .filter(({ item }) => {
        if (galleryPhaseFilter !== 'all' && item.phaseId !== galleryPhaseFilter) return false;
        if (!q) return true;
        return `${item.volume} ${item.chapterNumber} ${item.chapterTitle}`.toLocaleLowerCase('ru').includes(q);
      });

    if (statusEl && galleryLoaded) {
      statusEl.textContent = filtered.length === galleryItems.length
        ? `Иллюстраций: ${galleryItems.length}`
        : `Показано ${filtered.length} из ${galleryItems.length}`;
    }

    const frag = document.createDocumentFragment();
    if (!filtered.length && galleryLoaded) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'Иллюстрации по этому фильтру не найдены.';
      frag.appendChild(empty);
    } else {
      for (const { item, globalIdx } of filtered) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'gallery-thumb';
        card.setAttribute('aria-label', `Иллюстрация из ${item.chapterNumber}: ${item.chapterTitle}`);

        const frame = document.createElement('div');
        frame.className = 'gallery-thumb__frame';
        const img = document.createElement('img');
        img.src = item.url;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => {
          frame.textContent = 'Недоступно';
          frame.style.fontSize = '12px';
          frame.style.color = 'var(--ink-muted)';
        });
        frame.appendChild(img);

        // Strictly chapter title & volume only — NO code alt description!
        const chName = document.createElement('span');
        chName.className = 'gallery-thumb__chapter';
        chName.textContent = `${item.chapterNumber} · ${item.chapterTitle}`;

        const vol = document.createElement('span');
        vol.className = 'gallery-thumb__vol';
        vol.textContent = `${item.volume} · Иллюстрация ${item.index}`;

        card.append(frame, chName, vol);
        card.addEventListener('click', () => dialog._showImage(globalIdx));
        frag.appendChild(card);
      }
    }

    gridEl.replaceChildren(frag);
  }

  async function loadGalleryItems() {
    if (galleryLoaded) return;
    if (galleryLoadPromise) return galleryLoadPromise;

    const statusEl = document.getElementById('gal-status');
    const chapters = manifest.chapters;
    const pending = chapters.filter((c) => !galleryChapterResults.has(c.id));
    let cursor = 0;
    let done = galleryChapterResults.size;

    const run = async () => {
      if (statusEl) statusEl.textContent = `Сканируем главы: ${done} из ${chapters.length}…`;
      async function worker() {
        while (cursor < pending.length) {
          const ch = pending[cursor++];
          try {
            const md = await loadChapterMarkdown(ch.id);
            galleryChapterResults.set(ch.id, extractChapterIllustrations(md));
          } catch {}
          done += 1;
          if (statusEl && (done % 4 === 0 || done === chapters.length)) {
            statusEl.textContent = `Сканируем главы: ${done} из ${chapters.length}…`;
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()));
      galleryLoaded = galleryChapterResults.size === chapters.length;
      galleryItems = chapters.flatMap((ch) => {
        const list = galleryChapterResults.get(ch.id) || [];
        return list.map((ill) => ({
          ...ill,
          chapterId: ch.id,
          phaseId: ch.phaseId,
          volume: ch.volume,
          chapterNumber: ch.number,
          chapterTitle: ch.cardTitle || ch.headerTitle || ch.number,
        }));
      });
      renderGalleryGrid();
    };

    galleryLoadPromise = run().finally(() => { galleryLoadPromise = null; });
    return galleryLoadPromise;
  }

  async function openGallery() {
    const dialog = buildGalleryDialog();
    renderGalleryPills();
    dialog._showGrid();
    dialog.showModal();
    await loadGalleryItems();
    renderGalleryGrid();
  }

  /* ==========================================================================
     BOOTSTRAP & KEYBOARD
     ========================================================================== */
  function renderRoute(chapterId, opts = {}) {
    if (!manifest) return;
    if (chapterId) renderChapterView(chapterId, opts);
    else {
      renderTocView();
      global.BunkoReader.syncBookmarkHeader?.();
    }
  }

  function bootstrap() {
    if (!global.REZERO_MANIFEST || !Array.isArray(global.REZERO_MANIFEST.chapters)) {
      mainEl.innerHTML = '<div class="bunko-sheet loading-sheet"><p class="loading-note">Не удалось загрузить каталог глав (data/manifest.js).</p></div>';
      return;
    }

    manifest = {
      ...global.REZERO_MANIFEST,
      chapters: [...global.REZERO_MANIFEST.chapters].sort((a, b) => a.order - b.order),
    };
    chaptersById.clear();
    for (const ch of manifest.chapters) chaptersById.set(ch.id, ch);

    initEffects();
    initSettings({ onAnimChange: setAnimationsEnabled });
    initBookmarks({
      getCurrentChapter: () => (currentChapterId ? chaptersById.get(currentChapterId) : null),
      getManifest: () => manifest,
      onJump: (chId, blockIdx) => {
        if (chId === currentChapterId) scrollToBookmarkBlock(blockIdx);
        else navigateTo(chId, { bookmarkBlock: blockIdx });
      },
      onTocRefresh: () => {
        if (!currentChapterId) renderTocView();
      },
    });

    homeLinkEl?.addEventListener('click', (e) => handleLinkClick(e, null));
    document.getElementById('open-gallery-btn')?.addEventListener('click', openGallery);

    drawerOpenBtn?.addEventListener('click', () => toggleDrawer(true));
    drawerCloseBtn?.addEventListener('click', () => toggleDrawer(false));
    drawerBackdrop?.addEventListener('click', () => toggleDrawer(false));
    drawerSearchEl?.addEventListener('input', renderDrawerList);

    document.getElementById('lightbox-close')?.addEventListener('click', () => lightboxDialog?.close());
    lightboxDialog?.addEventListener('click', (e) => {
      if (e.target === lightboxDialog) lightboxDialog.close();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawerEl?.classList.contains('open')) {
        toggleDrawer(false);
        return;
      }
      const anyModalOpen = document.querySelector('dialog[open]');
      if (anyModalOpen || !currentChapterId) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;

      const idx = manifest.chapters.findIndex((c) => c.id === currentChapterId);
      if (idx === -1) return;
      if (e.key === 'ArrowLeft' && idx > 0) navigateTo(manifest.chapters[idx - 1].id);
      else if (e.key === 'ArrowRight' && idx + 1 < manifest.chapters.length) navigateTo(manifest.chapters[idx + 1].id);
    });

    window.addEventListener('popstate', () => renderRoute(getRouteChapterId()));
    window.addEventListener('hashchange', () => {
      if (window.location.hash === '#main-content') return;
      renderRoute(getRouteChapterId());
    });

    renderRoute(getRouteChapterId());
  }

  bootstrap();
})(window);
