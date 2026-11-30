/**
 * Single-Page Application router and reader controller for Re:Zero Arc 10.
 * Loads chapter data lazily via dynamic <script> registration (data/chapters/<id>.js),
 * working seamlessly on both https:// (GitHub Pages) and direct file:/// double-click
 * with zero per-chapter HTML files and zero CORS errors.
 */
(function (global) {
  'use strict';

  const {
    renderChapterMarkdown,
    extractChapterIllustrations,
    initSettings,
    readStorage,
    writeStorage,
    initEffects,
    observeChapterSpecials,
    observeReveals,
    setAnimationsEnabled,
  } = global.ReZeroReader;

  const PROGRESS_KEY = 'rezero-reading-progress';
  const IS_FILE_PROTOCOL = window.location.protocol === 'file:';

  let manifest = null;
  const chaptersById = new Map();
  const chapterCache = new Map();
  const pendingChapterLoads = new Map();
  let currentChapterId = null;
  let renderToken = 0;
  let galleryDialog = null;
  let galleryGrid = null;
  let galleryStatus = null;
  let gallerySearch = null;
  let galleryFilterEmpty = null;
  let galleryActiveCard = null;
  let galleryViewer = null;
  let galleryItems = [];
  const galleryChapterResults = new Map();
  let galleryLoaded = false;
  let galleryLoadPromise = null;
  let galleryFailedChapters = 0;
  let galleryActiveIndex = 0;

  const heroSection = document.getElementById('hero-section');
  const mainEl = document.getElementById('main-content');
  const navEl = document.getElementById('chapter-nav');
  const headerTitleEl = document.getElementById('header-title');
  const headerPovEl = document.getElementById('pov-indicator');
  const headerHomeLink = document.getElementById('header-home-link');

  // Global callback invoked by lazily-loaded data/chapters/<id>.js files
  global.REZERO_REGISTER_CHAPTER = function registerChapter(chapterId, markdownText) {
    chapterCache.set(chapterId, markdownText);
    const pending = pendingChapterLoads.get(chapterId);
    if (pending) {
      pending.resolve(markdownText);
      pendingChapterLoads.delete(chapterId);
    }
  };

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

  function recordChapterVisit(chapterId) {
    const progress = loadProgress();
    const visitedSet = new Set(progress.visited);
    visitedSet.add(chapterId);
    writeStorage(
      PROGRESS_KEY,
      JSON.stringify({
        lastChapter: chapterId,
        visited: Array.from(visitedSet),
      })
    );
  }

  function getRouteChapterId() {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get('chapter');
    if (fromQuery) return fromQuery.trim().toLowerCase();

    const hash = window.location.hash.replace(/^#/, '').trim();
    const hashParams = new URLSearchParams(hash);
    const hashChapter = hashParams.get('chapter');
    if (hashChapter) return hashChapter.trim().toLowerCase();
    if (/^10-[a-z0-9-]+$/i.test(hash)) {
      return hash.toLowerCase();
    }
    return null;
  }

  function getRouteIllustrationIndex() {
    const params = new URLSearchParams(window.location.search);
    const value = params.get('illustration')
      || new URLSearchParams(window.location.hash.replace(/^#/, '')).get('illustration');
    if (!value || !/^\d+$/.test(value)) return null;
    const index = Number(value);
    return Number.isSafeInteger(index) && index > 0 ? index : null;
  }

  function buildChapterHref(chapterId) {
    if (!chapterId) {
      return IS_FILE_PROTOCOL ? '#toc' : 'index.html';
    }
    return IS_FILE_PROTOCOL
      ? `#chapter=${encodeURIComponent(chapterId)}`
      : `?chapter=${encodeURIComponent(chapterId)}`;
  }

  function navigateTo(chapterId, { replace = false, illustrationIndex = null } = {}) {
    const safeIllustrationIndex = Number.isInteger(illustrationIndex) && illustrationIndex > 0
      ? illustrationIndex
      : null;
    if (IS_FILE_PROTOCOL) {
      const targetHash = chapterId
        ? `#chapter=${encodeURIComponent(chapterId)}${safeIllustrationIndex ? `&illustration=${safeIllustrationIndex}` : ''}`
        : '#';
      if (replace) {
        window.location.replace(targetHash);
      } else if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
      renderRoute(chapterId);
      return;
    }

    const href = chapterId
      ? `?chapter=${encodeURIComponent(chapterId)}${safeIllustrationIndex ? `&illustration=${safeIllustrationIndex}` : ''}`
      : './';
    try {
      if (replace) {
        window.history.replaceState({ chapterId }, '', href);
      } else {
        window.history.pushState({ chapterId }, '', href);
      }
    } catch {
      window.location.hash = chapterId
        ? `chapter=${encodeURIComponent(chapterId)}${safeIllustrationIndex ? `&illustration=${safeIllustrationIndex}` : ''}`
        : '';
    }
    renderRoute(chapterId);
  }

  function handleSpaLinkClick(event, chapterId) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigateTo(chapterId);
  }

  function loadChapterMarkdown(chapterId) {
    if (chapterCache.has(chapterId)) {
      return Promise.resolve(chapterCache.get(chapterId));
    }
    if (pendingChapterLoads.has(chapterId)) {
      return pendingChapterLoads.get(chapterId).promise;
    }

    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    pendingChapterLoads.set(chapterId, { promise, resolve: resolveFn, reject: rejectFn });

    const script = document.createElement('script');
    script.src = `data/chapters/${encodeURIComponent(chapterId)}.js`;
    script.async = true;
    script.addEventListener('load', () => {
      script.remove();
      if (!chapterCache.has(chapterId) && pendingChapterLoads.has(chapterId)) {
        pendingChapterLoads.delete(chapterId);
        rejectFn(new Error('Глава не зарегистрировала содержимое'));
      }
    });
    script.addEventListener('error', () => {
      script.remove();
      if (pendingChapterLoads.has(chapterId)) {
        pendingChapterLoads.delete(chapterId);
        rejectFn(new Error(`Не удалось загрузить файл data/chapters/${chapterId}.js`));
      }
    });
    document.head.appendChild(script);

    return promise;
  }

  function prefetchNextChapter(chapterId) {
    const list = manifest?.chapters || [];
    const idx = list.findIndex((c) => c.id === chapterId);
    if (idx === -1 || idx + 1 >= list.length) return;
    const nextId = list[idx + 1].id;
    if (chapterCache.has(nextId)) return;

    const schedule = window.requestIdleCallback || ((cb) => setTimeout(cb, 1200));
    schedule(() => {
      loadChapterMarkdown(nextId).catch(() => {});
    });
  }

  function createHeroArc(arc) {
    const wrap = document.createElement('div');
    wrap.className = 'arc-title-block';

    const kanji = document.createElement('div');
    kanji.className = 'arc-kanji';
    kanji.textContent = arc.kanji;

    const label = document.createElement('div');
    label.className = 'arc-label';
    label.textContent = arc.series;

    const h1 = document.createElement('h1');
    h1.className = 'arc-num';
    h1.textContent = arc.number;

    const title = document.createElement('div');
    title.className = 'arc-title';
    title.textContent = arc.subtitle;

    const tagline = document.createElement('div');
    tagline.className = 'arc-tagline';
    tagline.textContent = arc.tagline;

    const hint = document.createElement('a');
    hint.className = 'scroll-hint';
    hint.href = '#main-content';
    hint.textContent = '↓ К главам';
    hint.addEventListener('click', (e) => {
      e.preventDefault();
      mainEl.scrollIntoView({ behavior: document.body.classList.contains('no-anim') ? 'instant' : 'smooth' });
    });

    const scrollDown = document.createElement('div');
    scrollDown.className = 'scroll-down';
    scrollDown.setAttribute('aria-hidden', 'true');
    const ch1 = document.createElement('div');
    ch1.className = 'scroll-chevron';
    const ch2 = document.createElement('div');
    ch2.className = 'scroll-chevron scroll-chevron-secondary';
    scrollDown.append(ch1, ch2);

    wrap.append(kanji, label, h1, title, tagline, hint, scrollDown);
    return wrap;
  }

  function createHeroChapter(chapter, arc) {
    const wrap = document.createElement('div');
    wrap.className = 'chapter-title-block';

    const kanji = document.createElement('div');
    kanji.className = 'chapter-kanji';
    kanji.textContent = chapter.kanji;

    const arcLabel = document.createElement('div');
    arcLabel.className = 'chapter-arc';
    arcLabel.textContent = `${arc.series} · ${arc.number}`;

    const h1 = document.createElement('h1');
    h1.className = 'chapter-num';
    h1.textContent = chapter.number;

    const sub = document.createElement('div');
    sub.className = 'chapter-subtitle';
    sub.textContent = chapter.subtitle;

    const hint = document.createElement('a');
    hint.className = 'scroll-hint';
    hint.href = '#main-content';
    hint.textContent = '↓ Читать';
    hint.addEventListener('click', (e) => {
      e.preventDefault();
      mainEl.scrollIntoView({ behavior: document.body.classList.contains('no-anim') ? 'instant' : 'smooth' });
    });

    const scrollDown = document.createElement('div');
    scrollDown.className = 'scroll-down';
    scrollDown.setAttribute('aria-hidden', 'true');
    const ch1 = document.createElement('div');
    ch1.className = 'scroll-chevron';
    const ch2 = document.createElement('div');
    ch2.className = 'scroll-chevron scroll-chevron-secondary';
    scrollDown.append(ch1, ch2);

    wrap.append(kanji, arcLabel, h1, sub, hint, scrollDown);
    return wrap;
  }

  function createDividerEl() {
    const div = document.createElement('div');
    div.className = 'section-divider reveal';
    div.setAttribute('aria-hidden', 'true');
    const l1 = document.createElement('span');
    l1.className = 'divider-line';
    const sig = document.createElement('span');
    sig.className = 'divider-sigil';
    sig.textContent = '△▼△▼△▼△';
    const l2 = document.createElement('span');
    l2.className = 'divider-line';
    div.append(l1, sig, l2);
    return div;
  }

  function createChapterCard(chapter, isVisited) {
    const link = document.createElement('a');
    link.className = isVisited ? 'chapter-card available visited' : 'chapter-card available';
    link.href = buildChapterHref(chapter.id);
    link.addEventListener('click', (e) => handleSpaLinkClick(e, chapter.id));

    const num = document.createElement('div');
    num.className = 'card-num';
    num.textContent = chapter.badge;

    const body = document.createElement('div');
    body.className = 'card-body';

    const title = document.createElement('div');
    title.className = 'card-title';
    title.textContent = chapter.cardTitle;

    const status = document.createElement('div');
    status.className = 'card-status status-available';
    status.textContent = isVisited ? 'Прочитано · Открыть' : 'Читать';

    body.append(title, status);

    const arrow = document.createElement('div');
    arrow.className = 'card-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '›';

    link.append(num, body, arrow);
    return link;
  }

  function createLockedCard(numVal) {
    const card = document.createElement('div');
    card.className = 'chapter-card locked';
    card.setAttribute('aria-disabled', 'true');

    const num = document.createElement('div');
    num.className = 'card-num';
    num.textContent = String(numVal).padStart(2, '0');

    const body = document.createElement('div');
    body.className = 'card-body';

    const title = document.createElement('div');
    title.className = 'card-title';
    title.textContent = `Глава ${numVal}`;

    const status = document.createElement('div');
    status.className = 'card-status status-locked';
    status.textContent = 'Не залита';

    body.append(title, status);

    const lock = document.createElement('div');
    lock.className = 'card-lock';
    lock.setAttribute('aria-hidden', 'true');
    lock.textContent = '⌘';

    card.append(num, body, lock);
    return card;
  }

  function renderTocView() {
    currentChapterId = null;
    document.body.classList.remove('mode-reader');
    document.body.classList.add('mode-toc');

    const { arc, phases, chapters } = manifest;
    document.title = `Re:Zero — ${arc.number} · ${arc.title}`;
    headerTitleEl.textContent = arc.title;
    headerPovEl.textContent = arc.volumesLabel;
    navEl.hidden = true;
    navEl.replaceChildren();

    heroSection.replaceChildren(createHeroArc(arc));

    const frag = document.createDocumentFragment();
    const progress = loadProgress();
    const visitedSet = new Set(progress.visited);

    const synopsis = document.createElement('section');
    synopsis.className = 'synopsis-block reveal';
    const synLabel = document.createElement('div');
    synLabel.className = 'synopsis-label';
    synLabel.textContent = 'Об арке';
    const synText = document.createElement('p');
    synText.className = 'synopsis-text';
    synText.textContent = arc.synopsis;
    synopsis.append(synLabel, synText);
    frag.appendChild(synopsis);

    if (progress.lastChapter && chaptersById.has(progress.lastChapter)) {
      const lastCh = chaptersById.get(progress.lastChapter);
      const resume = document.createElement('a');
      resume.className = 'resume-card reveal';
      resume.href = buildChapterHref(lastCh.id);
      resume.addEventListener('click', (e) => handleSpaLinkClick(e, lastCh.id));

      const meta = document.createElement('div');
      meta.className = 'resume-meta';
      const rLabel = document.createElement('span');
      rLabel.className = 'resume-label';
      rLabel.textContent = 'Продолжить чтение';
      const rTitle = document.createElement('span');
      rTitle.className = 'resume-title';
      rTitle.textContent = `${lastCh.number} · ${lastCh.cardTitle}`;
      meta.append(rLabel, rTitle);

      const action = document.createElement('span');
      action.className = 'resume-action';
      action.textContent = 'Открыть →';

      resume.append(meta, action);
      frag.appendChild(resume);
    }

    const volTag = document.createElement('div');
    volTag.className = 'volume-tag reveal';
    volTag.textContent = arc.volumesTag;
    frag.appendChild(volTag);

    frag.appendChild(createDividerEl());

    const toolbar = document.createElement('div');
    toolbar.className = 'toc-toolbar reveal';
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'toc-search';
    searchInput.placeholder = 'Поиск главы по номеру, названию или тому…';
    searchInput.setAttribute('aria-label', 'Поиск по главам');

    const countBadge = document.createElement('span');
    countBadge.className = 'toc-count';
    countBadge.textContent = `Доступно глав: ${chapters.length}`;

    toolbar.append(searchInput, countBadge, createGalleryButton());
    frag.appendChild(toolbar);

    const phasesContainer = document.createElement('div');
    phasesContainer.id = 'toc-phases';
    frag.appendChild(phasesContainer);

    function renderPhases(queryText) {
      const q = queryText.trim().toLowerCase();
      const listFrag = document.createDocumentFragment();
      let visibleCount = 0;

      for (const phase of phases) {
        const section = document.createElement('section');
        section.className = 'phase-section';

        const cards = [];
        if (phase.lockedRange) {
          if (!q) {
            const [start, end] = phase.lockedRange;
            for (let n = start; n <= end; n++) {
              cards.push(createLockedCard(n));
            }
          }
        } else {
          const phaseChapters = chapters.filter((c) => c.phaseId === phase.id);
          for (const ch of phaseChapters) {
            const hay = `${ch.number} ${ch.cardTitle} ${ch.headerTitle} ${ch.kanji} ${ch.volume} ${ch.id}`.toLowerCase();
            if (!q || hay.includes(q)) {
              cards.push(createChapterCard(ch, visitedSet.has(ch.id)));
              visibleCount += 1;
            }
          }
        }

        if (!cards.length) continue;

        const pHeader = document.createElement('div');
        pHeader.className = 'phase-header reveal';
        const pLabel = document.createElement('div');
        pLabel.className = 'phase-label';
        pLabel.textContent = phase.volume;
        const pName = document.createElement('h2');
        pName.className = 'phase-name';
        pName.textContent = phase.title;
        pHeader.append(pLabel, pName);

        const grid = document.createElement('div');
        grid.className = 'chapters-grid';
        grid.append(...cards);

        section.append(pHeader, grid);
        listFrag.appendChild(section);
      }

      if (q && visibleCount === 0) {
        const empty = document.createElement('div');
        empty.className = 'status-card';
        const msg = document.createElement('p');
        msg.className = 'status-message';
        msg.textContent = `По запросу «${queryText.trim()}» главы не найдены.`;
        empty.appendChild(msg);
        listFrag.appendChild(empty);
      }

      countBadge.textContent = q
        ? `Найдено: ${visibleCount} из ${chapters.length}`
        : `Доступно глав: ${chapters.length}`;

      phasesContainer.replaceChildren(listFrag);
      observeReveals(phasesContainer);
    }

    searchInput.addEventListener('input', () => renderPhases(searchInput.value));

    const endMark = document.createElement('div');
    endMark.className = 'arc-end-mark reveal';
    const ek = document.createElement('span');
    ek.className = 'kanji';
    ek.textContent = arc.kanjiCompact;
    const el = document.createElement('span');
    el.className = 'label';
    el.textContent = `${arc.number} · ${arc.title}`;
    endMark.append(ek, el);
    frag.appendChild(endMark);

    mainEl.replaceChildren(frag);
    renderPhases('');
    observeReveals(mainEl);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }


  function createGalleryDialog() {
    const dialog = document.createElement('dialog');
    dialog.className = 'illustration-gallery';
    dialog.setAttribute('aria-label', 'Галерея иллюстраций');

    const header = document.createElement('div');
    header.className = 'gallery-header';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'gallery-back';
    back.textContent = '← Назад';
    back.setAttribute('aria-label', 'Вернуться к галерее');
    back.hidden = true;
    back.addEventListener('click', () => dialog._showGrid());

    const title = document.createElement('h2');
    title.className = 'gallery-title';
    title.textContent = 'Иллюстрации арки';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'gallery-close';
    close.setAttribute('aria-label', 'Закрыть галерею');
    close.textContent = '×';
    close.addEventListener('click', () => dialog.close());
    header.append(back, title, close);

    galleryStatus = document.createElement('div');
    galleryStatus.className = 'gallery-status';
    galleryStatus.setAttribute('role', 'status');
    galleryStatus.setAttribute('aria-live', 'polite');
    galleryStatus.textContent = 'Иллюстрации появятся здесь.';

    galleryGrid = document.createElement('div');
    galleryGrid.className = 'gallery-grid';

    gallerySearch = document.createElement('input');
    gallerySearch.type = 'search';
    gallerySearch.className = 'gallery-search';
    gallerySearch.placeholder = 'Поиск по описанию или главе…';
    gallerySearch.setAttribute('aria-label', 'Поиск иллюстраций по описанию или главе');
    gallerySearch.addEventListener('input', filterGalleryGrid);

    galleryViewer = document.createElement('div');
    galleryViewer.className = 'gallery-viewer';
    galleryViewer.setAttribute('role', 'group');
    galleryViewer.setAttribute('aria-label', 'Просмотр иллюстраций');
    galleryViewer.tabIndex = -1;
    galleryViewer.hidden = true;

    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'gallery-arrow gallery-prev';
    prev.setAttribute('aria-label', 'Предыдущее изображение');
    prev.textContent = '‹';
    const imageWrap = document.createElement('div');
    imageWrap.className = 'gallery-image-wrap';
    const image = document.createElement('img');
    image.className = 'gallery-full-image';
    image.alt = '';
    image.addEventListener('error', () => {
      if (galleryItems[galleryActiveIndex]?.url !== image.dataset.galleryUrl) return;
      image.classList.add('gallery-image-failed');
      image.alt = `Изображение недоступно: ${galleryItems[galleryActiveIndex]?.alt || galleryItems[galleryActiveIndex]?.chapterTitle || ''}`;
    });
    const caption = document.createElement('div');
    caption.className = 'gallery-image-caption';
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'gallery-jump-link';
    jump.textContent = '↗ К месту в главе';
    jump.addEventListener('click', () => {
      const item = galleryItems[galleryActiveIndex];
      if (!item) return;
      dialog.close();
      navigateTo(item.chapterId, { illustrationIndex: item.index });
    });
    imageWrap.append(image, caption, jump);
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'gallery-arrow gallery-next';
    next.setAttribute('aria-label', 'Следующее изображение');
    next.textContent = '›';
    galleryViewer.append(prev, imageWrap, next);

    function showImage(index) {
      if (!galleryItems.length) return;
      galleryActiveIndex = (index + galleryItems.length) % galleryItems.length;
      const item = galleryItems[galleryActiveIndex];
      image.dataset.galleryUrl = item.url;
      image.src = item.url;
      image.alt = item.alt || item.chapterTitle;
      image.classList.remove('gallery-image-failed');
      caption.textContent = [item.alt, item.chapterNumber, item.chapterTitle]
        .filter(Boolean).join(' · ');
      galleryStatus.textContent = `${galleryActiveIndex + 1} из ${galleryItems.length}`;
      galleryViewer.setAttribute('aria-label', `Иллюстрация ${galleryActiveIndex + 1} из ${galleryItems.length}`);
      gallerySearch.hidden = true;
      back.hidden = false;
      galleryViewer.classList.remove('gallery-view-exit');
      galleryViewer.classList.add('gallery-view-enter');
      image.classList.remove('gallery-image-enter');
      void image.offsetWidth;
      image.classList.add('gallery-image-enter');
    }

    function showGrid() {
      galleryViewer.hidden = true;
      galleryViewer.classList.remove('gallery-view-enter');
      galleryGrid.hidden = false;
      gallerySearch.hidden = false;
      galleryGrid.classList.remove('gallery-grid-enter');
      void galleryGrid.offsetWidth;
      galleryGrid.classList.add('gallery-grid-enter');
      back.hidden = true;
      updateGalleryStatus();
      if (galleryActiveCard && !galleryActiveCard.hidden) galleryActiveCard.focus();
      else gallerySearch.focus();
    }

    prev.addEventListener('click', () => showImage(galleryActiveIndex - 1));
    next.addEventListener('click', () => showImage(galleryActiveIndex + 1));
    let pointerStart = null;
    galleryViewer.addEventListener('pointerdown', (event) => {
      pointerStart = event.pointerType === 'touch' && !event.target.closest('button')
        ? { x: event.clientX, y: event.clientY }
        : null;
    });
    galleryViewer.addEventListener('pointerup', (event) => {
      if (!pointerStart) return;
      const deltaX = event.clientX - pointerStart.x;
      const deltaY = event.clientY - pointerStart.y;
      pointerStart = null;
      if (Math.abs(deltaX) > 45 && Math.abs(deltaX) > Math.abs(deltaY) * 1.2) {
        showImage(galleryActiveIndex + (deltaX < 0 ? 1 : -1));
      }
    });
    galleryViewer.addEventListener('pointercancel', () => { pointerStart = null; });

    dialog.addEventListener('keydown', (event) => {
      if (galleryViewer.hidden) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        showImage(galleryActiveIndex - 1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        showImage(galleryActiveIndex + 1);
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        showGrid();
      } else if (event.key === 'Home') {
        event.preventDefault();
        showImage(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        showImage(galleryItems.length - 1);
      }
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });

    dialog.append(header, galleryStatus, gallerySearch, galleryGrid, galleryViewer);
    document.body.appendChild(dialog);
    galleryDialog = dialog;
    dialog._showImage = showImage;
    dialog._showGrid = showGrid;
  }

  async function loadGalleryItems() {
    if (galleryLoadPromise) return galleryLoadPromise;
    galleryLoadPromise = loadGalleryItemsOnce();
    try {
      await galleryLoadPromise;
    } finally {
      galleryLoadPromise = null;
      updateGalleryStatus();
    }
  }

  async function loadGalleryItemsOnce() {
    if (galleryLoaded) return;
    const chapters = manifest.chapters;
    const pending = chapters.filter((chapter) => !galleryChapterResults.has(chapter.id));
    let nextIndex = 0;
    let completed = galleryChapterResults.size;
    updateGalleryStatus(`Загружаем главы: ${completed} из ${chapters.length}…`);

    async function worker() {
      while (nextIndex < pending.length) {
        const chapter = pending[nextIndex++];
        try {
          const markdown = await loadChapterMarkdown(chapter.id);
          galleryChapterResults.set(chapter.id, {
            chapter,
            illustrations: extractChapterIllustrations(markdown),
          });
        } catch {
          // Keep failed chapters out of the result cache so the next open can retry them.
        }
        completed += 1;
        if (completed % 4 === 0 || completed === chapters.length) {
          updateGalleryStatus(`Обработано глав: ${completed} из ${chapters.length}…`);
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()));
    galleryLoaded = galleryChapterResults.size === chapters.length;
    galleryFailedChapters = chapters.length - galleryChapterResults.size;
    galleryItems = chapters.flatMap((chapter) => {
      const result = galleryChapterResults.get(chapter.id);
      if (!result) return [];
      return result.illustrations.map((illustration) => ({
        ...illustration,
        chapterId: chapter.id,
        chapterNumber: chapter.number,
        chapterTitle: chapter.cardTitle || chapter.headerTitle || chapter.number,
        order: chapter.order,
      }));
    });

    galleryGrid.replaceChildren();
    galleryActiveCard = null;
    galleryFilterEmpty = null;

    for (let index = 0; index < galleryItems.length; index += 1) {
      const item = galleryItems[index];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'gallery-thumb';
      card.style.setProperty('--gallery-item-index', index);
      card.setAttribute('aria-label', `Открыть иллюстрацию: ${item.alt || item.chapterTitle}`);
      card.dataset.search = `${item.alt} ${item.chapterNumber} ${item.chapterTitle}`.toLocaleLowerCase('ru');

      const image = document.createElement('img');
      image.alt = item.alt;
      image.loading = 'lazy';
      image.decoding = 'async';
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('error', () => {
        const fallback = document.createElement('span');
        fallback.className = 'gallery-image-placeholder';
        fallback.textContent = 'Изображение недоступно';
        fallback.setAttribute('aria-label', fallback.textContent);
        image.replaceWith(fallback);
      });

      const caption = document.createElement('span');
      caption.className = 'gallery-thumb-caption';
      caption.textContent = item.alt || 'Без описания';
      const chapter = document.createElement('span');
      chapter.className = 'gallery-thumb-chapter';
      chapter.textContent = `${item.chapterNumber} · ${item.chapterTitle}`;

      card.append(image, caption, chapter);
      card.addEventListener('click', () => {
        galleryActiveCard = card;
        galleryGrid.hidden = true;
        galleryViewer.hidden = false;
        galleryViewer.classList.remove('gallery-view-enter');
        void galleryViewer.offsetWidth;
        galleryDialog._showImage(index);
        galleryDialog.querySelector('.gallery-back')?.focus();
      });
      galleryGrid.appendChild(card);
      image.src = item.url;
    }

    updateGalleryStatus();
    if (!galleryItems.length && galleryLoaded) {
      const empty = document.createElement('p');
      empty.className = 'gallery-empty';
      empty.textContent = 'В опубликованных главах пока не найдено иллюстраций.';
      galleryGrid.appendChild(empty);
    }
    filterGalleryGrid();
  }

  function updateGalleryStatus(message = '') {
    if (!galleryStatus) return;
    const query = gallerySearch?.value.trim().toLocaleLowerCase('ru') || '';
    const cards = galleryGrid ? Array.from(galleryGrid.querySelectorAll('.gallery-thumb')) : [];
    const visibleCount = cards.filter((card) => !card.hidden).length;
    const countText = query
      ? `Показано ${visibleCount} из ${galleryItems.length} иллюстраций`
      : `Найдено иллюстраций: ${galleryItems.length}`;
    const statusText = message || (galleryFailedChapters
      ? `${countText}. Не загрузились главы: ${galleryFailedChapters}.`
      : countText);
    galleryStatus.replaceChildren(document.createTextNode(statusText));

    if (!message && galleryFailedChapters && !galleryLoadPromise) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'gallery-retry';
      retry.textContent = 'Повторить';
      retry.addEventListener('click', async () => {
        retry.disabled = true;
        await loadGalleryItems();
      });
      galleryStatus.append(' ', retry);
    }
  }

  function filterGalleryGrid() {
    if (!galleryGrid || !gallerySearch) return;
    const query = gallerySearch.value.trim().toLocaleLowerCase('ru');
    let visibleCount = 0;
    for (const card of galleryGrid.querySelectorAll('.gallery-thumb')) {
      card.hidden = Boolean(query) && !card.dataset.search.includes(query);
      if (!card.hidden) visibleCount += 1;
    }
    galleryFilterEmpty?.remove();
    galleryFilterEmpty = null;
    if (query && galleryItems.length && visibleCount === 0) {
      galleryFilterEmpty = document.createElement('p');
      galleryFilterEmpty.className = 'gallery-empty gallery-filter-empty';
      galleryFilterEmpty.textContent = 'По этому запросу ничего не найдено.';
      galleryGrid.appendChild(galleryFilterEmpty);
    }
    if (galleryActiveCard?.hidden) galleryActiveCard = null;
    updateGalleryStatus();
  }

  async function openIllustrationGallery() {
    if (!galleryDialog) createGalleryDialog();
    galleryDialog.showModal();
    galleryGrid.hidden = false;
    galleryViewer.hidden = true;
    gallerySearch.hidden = false;
    galleryDialog.querySelector('.gallery-back').hidden = true;
    if (!galleryLoaded) {
      galleryGrid.replaceChildren();
      await loadGalleryItems();
    } else {
      updateGalleryStatus();
    }
  }

  function createGalleryButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'nav-btn gallery-open-btn';
    button.textContent = '▧ Галерея';
    button.setAttribute('aria-label', 'Открыть галерею иллюстраций арки');
    button.addEventListener('click', openIllustrationGallery);
    return button;
  }

  function buildChapterNav(chapterIndex) {
    const chapters = manifest.chapters;
    const prev = chapterIndex > 0 ? chapters[chapterIndex - 1] : null;
    const next = chapterIndex + 1 < chapters.length ? chapters[chapterIndex + 1] : null;
    const current = chapters[chapterIndex];

    const frag = document.createDocumentFragment();
    const primaryRow = document.createElement('div');
    primaryRow.className = 'nav-primary-row';

    if (prev) {
      const a = document.createElement('a');
      a.className = 'nav-btn nav-btn-prev';
      a.href = buildChapterHref(prev.id);
      a.addEventListener('click', (e) => handleSpaLinkClick(e, prev.id));
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '←';
      const text = document.createElement('span');
      text.textContent = prev.number;
      a.append(icon, text);
      primaryRow.appendChild(a);
    }

    const tocBtn = document.createElement('a');
    tocBtn.className = 'nav-btn nav-btn-toc';
    tocBtn.href = buildChapterHref(null);
    tocBtn.addEventListener('click', (e) => handleSpaLinkClick(e, null));
    const tocIcon = document.createElement('span');
    tocIcon.setAttribute('aria-hidden', 'true');
    tocIcon.textContent = '☰';
    const tocText = document.createElement('span');
    tocText.textContent = 'Оглавление';
    tocBtn.append(tocIcon, tocText);
    primaryRow.appendChild(tocBtn);

    if (next) {
      const a = document.createElement('a');
      a.className = 'nav-btn nav-btn-next';
      a.href = buildChapterHref(next.id);
      a.addEventListener('click', (e) => handleSpaLinkClick(e, next.id));
      const text = document.createElement('span');
      text.textContent = next.number;
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '→';
      a.append(text, icon);
      primaryRow.appendChild(a);
    }

    frag.appendChild(primaryRow);

    const jumpRow = document.createElement('div');
    jumpRow.className = 'nav-jump-row';

    const select = document.createElement('select');
    select.className = 'nav-jump-select';
    select.setAttribute('aria-label', 'Быстрый переход к главе');
    for (const ch of chapters) {
      const opt = document.createElement('option');
      opt.value = ch.id;
      opt.textContent = `${ch.number} — ${ch.cardTitle}`;
      if (ch.id === current.id) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      if (select.value && select.value !== currentChapterId) {
        navigateTo(select.value);
      }
    });
    jumpRow.appendChild(select);
    jumpRow.appendChild(createGalleryButton());
    frag.appendChild(jumpRow);

    navEl.replaceChildren(frag);
    navEl.hidden = false;
  }

  function createChapterEndMark(chapter) {
    const wrap = document.createElement('div');
    wrap.className = 'chapter-end-mark reveal';

    const label = document.createElement('div');
    label.className = 'chapter-end-mark-label';
    label.textContent = chapter.endLabel || 'Конец главы';

    const kanji = document.createElement('div');
    kanji.className = 'chapter-end-mark-kanji';
    kanji.textContent = chapter.kanji;

    const meta = document.createElement('div');
    meta.className = 'chapter-end-mark-meta';
    meta.textContent = `${manifest.arc.number} · ${chapter.number}`;

    wrap.append(label, kanji, meta);
    return wrap;
  }

  function renderErrorCard(message, retryFn) {
    const card = document.createElement('div');
    card.className = 'status-card';

    const p = document.createElement('p');
    p.className = 'status-message';
    p.textContent = message;
    card.appendChild(p);

    const actions = document.createElement('div');
    actions.className = 'nav-primary-row';
    actions.style.marginTop = '8px';

    if (retryFn) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'nav-btn';
      retry.textContent = 'Повторить';
      retry.addEventListener('click', retryFn);
      actions.appendChild(retry);
    }

    const back = document.createElement('a');
    back.className = 'nav-btn nav-btn-toc';
    back.href = buildChapterHref(null);
    back.textContent = 'К оглавлению';
    back.addEventListener('click', (e) => handleSpaLinkClick(e, null));
    actions.appendChild(back);

    card.appendChild(actions);
    mainEl.replaceChildren(card);
  }

  async function renderChapterView(chapterId) {
    const token = ++renderToken;
    const chapter = chaptersById.get(chapterId);

    if (!chapter) {
      document.body.classList.remove('mode-reader');
      document.body.classList.add('mode-toc');
      heroSection.replaceChildren();
      navEl.hidden = true;
      renderErrorCard(`Глава «${chapterId}» не найдена в каталоге.`, null);
      return;
    }

    currentChapterId = chapterId;
    document.body.classList.remove('mode-toc');
    document.body.classList.add('mode-reader');

    document.title = chapter.title;
    headerTitleEl.textContent = chapter.headerTitle;
    headerPovEl.textContent = chapter.volume;
    heroSection.replaceChildren(createHeroChapter(chapter, manifest.arc));

    const loading = document.createElement('div');
    loading.className = 'status-card';
    const loadingMsg = document.createElement('p');
    loadingMsg.className = 'status-message';
    loadingMsg.textContent = `Загрузка: ${chapter.number}…`;
    loading.appendChild(loadingMsg);
    mainEl.replaceChildren(loading);
    navEl.hidden = true;

    window.scrollTo({ top: 0, behavior: 'instant' });

    try {
      const mdText = await loadChapterMarkdown(chapterId);
      if (token !== renderToken) return;

      const contentFrag = renderChapterMarkdown(mdText, chapterId);

      const endMark = createChapterEndMark(chapter);
      const firstNote = contentFrag.querySelector('.jp-minute');
      if (firstNote) {
        contentFrag.insertBefore(endMark, firstNote);
      } else {
        contentFrag.appendChild(endMark);
      }

      mainEl.replaceChildren(contentFrag);
      recordChapterVisit(chapterId);

      const illustrationIndex = getRouteIllustrationIndex();
      if (illustrationIndex) {
        const target = document.getElementById(`illustration-${chapterId}-${illustrationIndex}`);
        if (target) {
          requestAnimationFrame(() => {
            if (!target.isConnected) return;
            const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            target.scrollIntoView({ behavior: reduceMotion ? 'instant' : 'smooth', block: 'center' });
            target.focus({ preventScroll: true });
            target.classList.add('illustration-target');
            window.setTimeout(() => target.classList.remove('illustration-target'), 1800);
          });
        }
      }

      const chapterIndex = manifest.chapters.findIndex((c) => c.id === chapterId);
      buildChapterNav(chapterIndex);

      observeReveals(mainEl);
      observeChapterSpecials(mainEl);
      prefetchNextChapter(chapterId);
    } catch (err) {
      if (token !== renderToken) return;
      renderErrorCard(
        `Не удалось загрузить текст главы (${err.message}).`,
        () => renderChapterView(chapterId)
      );
    }
  }

  function renderRoute(chapterId) {
    if (!manifest) return;
    if (chapterId) {
      renderChapterView(chapterId);
    } else {
      renderTocView();
    }
  }

  function initKeyboardShortcuts() {
    document.addEventListener('keydown', (event) => {
      if (!currentChapterId || !manifest || galleryDialog?.open) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const idx = manifest.chapters.findIndex((c) => c.id === currentChapterId);
      if (idx === -1) return;

      if (event.key === 'ArrowLeft' && idx > 0) {
        navigateTo(manifest.chapters[idx - 1].id);
      } else if (event.key === 'ArrowRight' && idx + 1 < manifest.chapters.length) {
        navigateTo(manifest.chapters[idx + 1].id);
      }
    });
  }

  function bootstrap() {
    createGalleryDialog();
    initEffects();
    initSettings({ onAnimChange: setAnimationsEnabled });
    initKeyboardShortcuts();

    if (headerHomeLink) {
      headerHomeLink.href = buildChapterHref(null);
      headerHomeLink.addEventListener('click', (e) => handleSpaLinkClick(e, null));
    }

    window.addEventListener('popstate', () => renderRoute(getRouteChapterId()));

    window.addEventListener('hashchange', () => {
      if (window.location.hash === '#main-content') return;
      renderRoute(getRouteChapterId());
    });

    if (!global.REZERO_MANIFEST || !Array.isArray(global.REZERO_MANIFEST.chapters)) {
      renderErrorCard('Не удалось загрузить каталог глав (data/manifest.js).', () => window.location.reload());
      return;
    }

    manifest = global.REZERO_MANIFEST;
    manifest.chapters.sort((a, b) => a.order - b.order);
    chaptersById.clear();
    for (const ch of manifest.chapters) {
      chaptersById.set(ch.id, ch);
    }
    renderRoute(getRouteChapterId());
  }

  bootstrap();
})(window);
