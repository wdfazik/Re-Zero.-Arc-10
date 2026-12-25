/**
 * Visual effects & animation controller for Re:Zero Arc 10 — Bunko Edition:
 * - Smooth reading progress ribbon & sticky header shadow
 * - Floating scroll-to-top button
 * - Gentle editorial `.reveal` observer with rapid-scroll sweep
 * - Dedicated viewport observer for Capella's `.moment-dread` impact animation
 */
(function (global) {
  'use strict';

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  let revealObserver = null;
  let dreadObserver = null;
  let animEnabled = true;

  function isMotionAllowed() {
    return animEnabled && !reducedMotionQuery.matches;
  }

  function createRevealObserver() {
    if (revealObserver) revealObserver.disconnect();
    revealObserver = new IntersectionObserver(
      (entries, observer) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);

        visible.forEach((entry, idx) => {
          const el = entry.target;
          observer.unobserve(el);
          const delay = Math.min(idx * 24, 96);
          if (delay > 0) {
            el.style.transitionDelay = `${delay}ms`;
            el.addEventListener('transitionend', () => { el.style.transitionDelay = ''; }, { once: true });
          }
          el.classList.add('visible');
        });
      },
      { threshold: 0.01, rootMargin: '140px 0px 140px 0px' }
    );
  }

  function revealInOrAboveViewport(container = document) {
    const thresholdY = window.innerHeight + 140;
    // Never trigger .moment-dread early!
    const els = container.querySelectorAll('.reveal:not(.visible):not(.moment-dread)');
    els.forEach((el) => {
      if (el.getBoundingClientRect().top <= thresholdY) {
        el.classList.add('visible');
        revealObserver?.unobserve(el);
      }
    });
  }

  function activateDreadWithoutMotion(el) {
    el.classList.add('visible', 'dread-triggered');
  }

  function createDreadObserver() {
    if (dreadObserver) dreadObserver.disconnect();
    dreadObserver = new IntersectionObserver(
      (entries, observer) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const el = entry.target;
          observer.unobserve(el);
          el.classList.add('visible');
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              el.classList.add('dread-triggered');
            });
          });
        });
      },
      { threshold: 0.22, rootMargin: '0px' }
    );
  }

  function observeReveals(container = document) {
    const els = Array.from(container.querySelectorAll('.reveal'));
    const dreadEls = els.filter((el) => el.classList.contains('moment-dread'));
    const regularEls = els.filter((el) => !el.classList.contains('moment-dread'));

    if (!isMotionAllowed() || typeof IntersectionObserver === 'undefined') {
      els.forEach((el) => {
        if (el.classList.contains('moment-dread')) activateDreadWithoutMotion(el);
        else el.classList.add('visible');
      });
      return;
    }

    if (dreadEls.length) {
      if (!dreadObserver) createDreadObserver();
      dreadEls.forEach((el) => {
        if (!el.classList.contains('dread-triggered')) dreadObserver.observe(el);
      });
    }

    if (!regularEls.length) return;
    if (!revealObserver) createRevealObserver();
    const thresholdY = window.innerHeight + 140;
    regularEls.forEach((el) => {
      if (el.classList.contains('visible')) return;
      if (el.getBoundingClientRect().top <= thresholdY) {
        el.classList.add('visible');
      } else {
        revealObserver.observe(el);
      }
    });
  }

  function revealAllImmediately() {
    if (dreadObserver) dreadObserver.disconnect();
    document.querySelectorAll('.reveal').forEach((el) => {
      if (el.classList.contains('moment-dread')) activateDreadWithoutMotion(el);
      else el.classList.add('visible');
    });
  }

  function setAnimationsEnabled(enabled) {
    animEnabled = Boolean(enabled);
    document.body.classList.toggle('no-anim', !animEnabled);
    if (!animEnabled || reducedMotionQuery.matches) {
      revealAllImmediately();
    }
  }

  function initEffects() {
    const progressBar = document.getElementById('progress-bar');
    const header = document.getElementById('site-header');
    const topBtn = document.getElementById('scroll-top-btn');

    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const y = window.scrollY;
        const scrollable = document.documentElement.scrollHeight - window.innerHeight;
        const ratio = scrollable > 0 ? Math.min(1, Math.max(0, y / scrollable)) : 0;

        if (progressBar) {
          progressBar.style.transform = `scaleX(${ratio})`;
        }
        if (header) {
          header.classList.toggle('is-scrolled', y > 16);
        }
        if (topBtn) {
          topBtn.classList.toggle('visible', y > 460);
        }
        if (isMotionAllowed()) {
          revealInOrAboveViewport(document);
        }
      });
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    onScroll();

    topBtn?.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: isMotionAllowed() ? 'smooth' : 'instant' });
    });

    reducedMotionQuery.addEventListener('change', () => {
      if (!isMotionAllowed()) revealAllImmediately();
    });
  }

  global.BunkoReader = global.BunkoReader || {};
  global.BunkoReader.initEffects = initEffects;
  global.BunkoReader.observeReveals = observeReveals;
  global.BunkoReader.setAnimationsEnabled = setAnimationsEnabled;
})(window);
