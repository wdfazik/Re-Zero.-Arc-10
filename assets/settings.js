/**
 * Detailed reading preferences & modal settings dialog for Re:Zero Arc 10 — Bunko Edition.
 * Inspired by rezero.ayamatsu settings UX, expanded for Bunko themes, accents, and animations.
 */
(function (global) {
  'use strict';

  const PREFS_KEY = 'rezero-bunko-prefs';

  const DEFAULT_PREFS = Object.freeze({
    theme: 'washi',
    accent: 'vermilion',
    font: 'Noto Serif',
    justify: false,
    size: 18,
    leading: 1.85,
    paraGap: 1.15,
    width: 720,
    indent: true,
    moments: true,
    anim: true,
    kanjiSpine: true,
  });

  const OPTIONAL_FONTS = Object.freeze({
    Literata: 'Literata:ital,opsz,wght@0,7..72,400;0,7..72,500;0,7..72,600;1,7..72,400',
    'PT Serif': 'PT+Serif:ital,wght@0,400;0,700;1,400',
    'EB Garamond': 'EB+Garamond:ital,wght@0,400;0,500;0,600;1,400',
    Lora: 'Lora:ital,wght@0,400;0,600;1,400',
  });

  const FONT_STACKS = Object.freeze({
    'Noto Serif': "'Noto Serif', Georgia, serif",
    Literata: "'Literata', Georgia, serif",
    'PT Serif': "'PT Serif', Georgia, serif",
    'EB Garamond': "'EB Garamond', Georgia, serif",
    Lora: "'Lora', Georgia, serif",
    Inter: "'Inter', system-ui, -apple-system, sans-serif",
  });

  const THEMES = [
    ['auto', 'Авто'],
    ['washi', 'Васи'],
    ['kinari', 'Кинари'],
    ['sumi', 'Суми'],
    ['oled', 'OLED'],
  ];

  const ACCENTS = [
    ['vermilion', 'Киноварь'],
    ['ochre', 'Охра'],
    ['graphite', 'Графит'],
  ];

  const FONTS = [
    ['Noto Serif', 'Noto Serif'],
    ['Literata', 'Literata'],
    ['PT Serif', 'PT Serif'],
    ['EB Garamond', 'Garamond'],
    ['Lora', 'Lora'],
    ['Inter', 'Без засечек'],
  ];

  const ALIGNS = [
    ['left', 'По левому краю'],
    ['justify', 'По ширине'],
  ];

  const loadedFonts = new Set(['Noto Serif', 'Inter']);
  const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');

  function readStorage(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function writeStorage(key, val) {
    try { localStorage.setItem(key, val); } catch {}
  }

  function getPrefs() {
    const raw = readStorage(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? { ...DEFAULT_PREFS, ...parsed } : { ...DEFAULT_PREFS };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  function ensureFontLoaded(name) {
    if (loadedFonts.has(name)) return;
    const spec = OPTIONAL_FONTS[name];
    if (!spec) return;
    loadedFonts.add(name);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${spec}&display=swap`;
    document.head.appendChild(link);
  }

  function resolveTheme(themePref) {
    if (themePref === 'auto') {
      return systemDarkQuery.matches ? 'sumi' : 'washi';
    }
    return ['washi', 'kinari', 'sumi', 'oled'].includes(themePref) ? themePref : 'washi';
  }

  function applyPrefs(prefs, onAnimChange) {
    const root = document.documentElement;
    const resolvedTheme = resolveTheme(prefs.theme);
    root.dataset.theme = resolvedTheme;
    root.dataset.accent = ['vermilion', 'ochre', 'graphite'].includes(prefs.accent) ? prefs.accent : 'vermilion';

    if (prefs.justify) root.dataset.align = 'justify';
    else delete root.dataset.align;

    if (prefs.indent) root.dataset.indent = 'on';
    else delete root.dataset.indent;

    if (prefs.kanjiSpine) delete root.dataset.kanjiSpine;
    else root.dataset.kanjiSpine = 'off';

    ensureFontLoaded(prefs.font);
    root.style.setProperty('--read-font', FONT_STACKS[prefs.font] || FONT_STACKS['Noto Serif']);
    root.style.setProperty('--read-size', `${prefs.size}px`);
    root.style.setProperty('--read-leading', String(prefs.leading));
    root.style.setProperty('--read-para-gap', `${prefs.paraGap}em`);
    root.style.setProperty('--read-width', `${prefs.width}px`);

    document.body.classList.toggle('plain-moments', !prefs.moments);
    onAnimChange?.(prefs.anim);

    const themeColors = { washi: '#F7F3EA', kinari: '#EFE6D3', sumi: '#17181C', oled: '#000000' };
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = themeColors[resolvedTheme] || themeColors.washi;
  }

  function segmentedHTML(name, legend, options, current, wrap = false) {
    return `
      <fieldset class="seg">
        <legend>${legend}</legend>
        <div class="seg__row${wrap ? ' seg__row--wrap' : ''}">
          ${options.map(([val, label]) => `
            <label class="seg__opt">
              <input type="radio" name="${name}" value="${val}"${val === current ? ' checked' : ''}>
              <span>${label}</span>
            </label>
          `).join('')}
        </div>
      </fieldset>
    `;
  }

  function rangeHTML(id, label, min, max, step, value, unit) {
    const formatted = (id === 'leading' || id === 'paraGap') ? Number(value).toFixed(2) : value;
    return `
      <div class="range-ctrl">
        <label for="pref-${id}">${label}</label>
        <output id="pref-${id}-out" for="pref-${id}">${formatted}${unit}</output>
        <input type="range" id="pref-${id}" name="${id}" min="${min}" max="${max}" step="${step}" value="${value}">
      </div>
    `;
  }

  function toggleHTML(name, title, desc, checked) {
    return `
      <label class="toggle-row">
        <span>
          <strong>${title}</strong>
          <small>${desc}</small>
        </span>
        <input type="checkbox" name="${name}"${checked ? ' checked' : ''}>
      </label>
    `;
  }

  function initSettings({ onAnimChange } = {}) {
    const dialog = document.getElementById('settings-dialog');
    const openBtn = document.getElementById('open-settings-btn');
    let prefs = getPrefs();
    applyPrefs(prefs, onAnimChange);

    if (!dialog) return;

    dialog.innerHTML = `
      <form method="dialog" class="settings__form">
        <div class="settings__head">
          <h2 id="settings-title">Настройки чтения</h2>
          <button type="submit" class="icon-close-btn" value="close" aria-label="Закрыть настройки">×</button>
        </div>

        ${segmentedHTML('theme', 'Оформление бумаги', THEMES, prefs.theme)}
        ${segmentedHTML('accent', 'Акцентный цвет', ACCENTS, prefs.accent)}
        ${segmentedHTML('font', 'Шрифт текста', FONTS, prefs.font, true)}
        ${segmentedHTML('align', 'Выравнивание', ALIGNS, prefs.justify ? 'justify' : 'left')}

        <div class="range-grid">
          ${rangeHTML('size', 'Размер текста', 15, 26, 1, prefs.size, ' px')}
          ${rangeHTML('leading', 'Межстрочный интервал', 1.35, 2.10, 0.05, prefs.leading, '×')}
          ${rangeHTML('paraGap', 'Отступ абзацев', 0.45, 2.00, 0.05, prefs.paraGap, '×')}
          ${rangeHTML('width', 'Ширина колонки', 520, 920, 20, prefs.width, ' px')}
        </div>

        <div class="toggles-stack">
          ${toggleHTML('indent', 'Красная строка', 'Отступ первой строки каждого абзаца', prefs.indent)}
          ${toggleHTML('moments', 'Эмоциональные блоки', 'Выделенные карточки ключевых сцен и спецблок Капеллы', prefs.moments)}
          ${toggleHTML('anim', 'Анимации и эффекты', 'Плавное появление текста, переходы и спецэффекты', prefs.anim)}
          ${toggleHTML('kanjiSpine', 'Вертикальные кандзи', 'Японская вязь вдоль правого края на широких экранах', prefs.kanjiSpine)}
        </div>

        <div class="settings__sample" aria-label="Предпросмотр текста">
          <p>Из всех стульев вокруг кровати лишь один так и остался отодвинутым. За пазухой он всё ещё не выпускал письмо, но тут в дверь постучали.</p>
          <p class="dialogue">— В таком случае в нашу последнюю ночь я попрошу передать нам лучшего вина.</p>
        </div>

        <div class="settings__foot">
          <button type="button" class="btn" id="settings-reset-btn">Сбросить</button>
          <button type="submit" class="btn btn--primary" value="close">Готово</button>
        </div>
      </form>
    `;

    function syncUI(p) {
      const units = { size: ' px', leading: '×', paraGap: '×', width: ' px' };
      for (const k of ['size', 'leading', 'paraGap', 'width']) {
        const inp = dialog.querySelector(`#pref-${k}`);
        const out = dialog.querySelector(`#pref-${k}-out`);
        if (inp) inp.value = String(p[k]);
        if (out) {
          const val = (k === 'leading' || k === 'paraGap') ? Number(p[k]).toFixed(2) : p[k];
          out.textContent = `${val}${units[k]}`;
        }
      }
      for (const k of ['theme', 'accent', 'font']) {
        dialog.querySelectorAll(`input[name="${k}"]`).forEach((r) => {
          r.checked = r.value === p[k];
        });
      }
      const alignVal = p.justify ? 'justify' : 'left';
      dialog.querySelectorAll('input[name="align"]').forEach((r) => {
        r.checked = r.value === alignVal;
      });
      for (const k of ['indent', 'moments', 'anim', 'kanjiSpine']) {
        const cb = dialog.querySelector(`input[name="${k}"]`);
        if (cb) cb.checked = Boolean(p[k]);
      }
    }

    function updatePrefs(patch) {
      prefs = { ...prefs, ...patch };
      writeStorage(PREFS_KEY, JSON.stringify(prefs));
      applyPrefs(prefs, onAnimChange);
      syncUI(prefs);
    }

    dialog.addEventListener('input', (e) => {
      const t = e.target;
      if (!t.name) return;
      if (t.name === 'align') {
        updatePrefs({ justify: t.value === 'justify' });
      } else if (t.type === 'checkbox') {
        updatePrefs({ [t.name]: t.checked });
      } else if (t.type === 'range') {
        updatePrefs({ [t.name]: Number(t.value) });
      } else {
        updatePrefs({ [t.name]: t.value });
      }
    });

    dialog.querySelector('#settings-reset-btn')?.addEventListener('click', () => {
      updatePrefs({ ...DEFAULT_PREFS });
      global.BunkoReader.showToast?.('Настройки сброшены по умолчанию');
    });

    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });

    openBtn?.addEventListener('click', () => {
      syncUI(prefs);
      dialog.showModal();
    });

    systemDarkQuery.addEventListener('change', () => {
      if (prefs.theme === 'auto') applyPrefs(prefs, onAnimChange);
    });

    window.addEventListener('storage', (e) => {
      if (e.key === PREFS_KEY) {
        prefs = getPrefs();
        applyPrefs(prefs, onAnimChange);
        syncUI(prefs);
      }
    });
  }

  global.BunkoReader = global.BunkoReader || {};
  global.BunkoReader.readStorage = readStorage;
  global.BunkoReader.writeStorage = writeStorage;
  global.BunkoReader.initSettings = initSettings;
})(window);
