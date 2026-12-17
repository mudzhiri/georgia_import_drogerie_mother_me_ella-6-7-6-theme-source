/**
 * MOTHER & ME — newsletter popup (MM-011 intelligent auto-display)
 * Manual [data-mm-nl-open] still works without eligibility gates.
 */
(function () {
  'use strict';

  var root = document.querySelector('[data-mm-nl]');
  if (!root) return;

  var storageKey = root.getAttribute('data-mm-nl-key') || 'mm-nl-dismissed-v1';
  var sessionShownKey = 'mm-nl-session-shown-v1';
  var sessionVisitsKey = 'mm-nl-eligible-visits-v1';
  var days = parseInt(root.getAttribute('data-mm-nl-days') || '14', 10);
  var ACTIVE_MS = 25000;
  var SCROLL_RATIO = 0.4;
  var COOLDOWN_MS = 10000;
  var TICK_MS = 500;

  var backdrop = root.querySelector('[data-mm-nl-backdrop]');
  var dialog = root.querySelector('[data-mm-nl-dialog]');
  var openers = document.querySelectorAll('[data-mm-nl-open]');
  var closers = root.querySelectorAll('[data-mm-nl-close]');
  var form = root.querySelector('form.mm-nl__form');
  var submit = root.querySelector('[data-mm-nl-submit]');
  var lastFocus = null;

  var activeMs = 0;
  var scrolledEnough = false;
  var coolDownUntil = 0;
  var wasBlocked = false;
  var tickTimer = null;
  var autoEnabled = root.getAttribute('data-mm-nl-auto') === 'true';
  var pageEligible = root.getAttribute('data-mm-nl-page-eligible') === 'true';
  var subscribed = root.getAttribute('data-mm-nl-subscribed') === 'true';

  function reducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function sessionGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function sessionSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (e) {
      /* ignore */
    }
  }

  function dismissed() {
    try {
      var raw = localStorage.getItem(storageKey);
      if (!raw) return false;
      var data = JSON.parse(raw);
      if (!data || !data.until) return false;
      return Date.now() < data.until;
    } catch (e) {
      return false;
    }
  }

  function persistDismiss() {
    try {
      var until = Date.now() + Math.max(1, days) * 24 * 60 * 60 * 1000;
      localStorage.setItem(storageKey, JSON.stringify({ until: until }));
    } catch (e) {
      /* ignore */
    }
  }

  function markSessionShown() {
    sessionSet(sessionShownKey, '1');
  }

  function sessionAlreadyShown() {
    return sessionGet(sessionShownKey) === '1';
  }

  function bumpEligibleVisit() {
    if (!pageEligible) return;
    var n = parseInt(sessionGet(sessionVisitsKey) || '0', 10);
    if (!Number.isFinite(n) || n < 0) n = 0;
    sessionSet(sessionVisitsKey, String(n + 1));
  }

  function eligibleVisitCount() {
    var n = parseInt(sessionGet(sessionVisitsKey) || '0', 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function focusables() {
    if (!dialog) return [];
    return Array.prototype.slice
      .call(
        dialog.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      )
      .filter(function (el) {
        return el.offsetParent !== null || el === document.activeElement;
      });
  }

  function tabVisible() {
    return document.visibilityState !== 'hidden';
  }

  function overlayBlocked() {
    var body = document.body;
    var html = document.documentElement;
    if (body.classList.contains('mm-search-open') || html.classList.contains('mm-search-open')) return true;
    if (body.classList.contains('menu_open')) return true;
    if (body.classList.contains('cart-sidebar-show')) return true;
    if (body.classList.contains('quick-view-show')) return true;
    if (body.classList.contains('open_search_mobile') || body.classList.contains('open_search_menu')) return true;
    if (html.classList.contains('mm-filters-open') || body.classList.contains('mm-filters-open')) return true;
    if (document.querySelector('.mm-collection-filters.is-panel-open, [data-mm-filters-root].is-panel-open')) {
      return true;
    }
    if (document.querySelector('.halo-quick-view-popup.is-show, [data-quick-view-popup].is-show')) return true;
    var searchPanel = document.getElementById('mm-search-panel');
    if (searchPanel && searchPanel.classList.contains('is-open')) return true;
    return false;
  }

  function formInteractionActive() {
    var el = document.activeElement;
    if (!el || !el.tagName) return false;
    if (root.contains(el)) return false;
    var tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function updateScrollFlag() {
    var doc = document.documentElement;
    var body = document.body;
    var scrollTop = window.scrollY || doc.scrollTop || 0;
    var height = Math.max(doc.scrollHeight, body ? body.scrollHeight : 0);
    var view = window.innerHeight || doc.clientHeight || 0;
    var maxScroll = Math.max(height - view, 0);
    if (maxScroll <= 80) {
      // Nearly no scroll room — engagement must come from a 2nd eligible visit
      return;
    }
    if (scrollTop / maxScroll >= SCROLL_RATIO) scrolledEnough = true;
  }

  function engagementMet() {
    updateScrollFlag();
    if (scrolledEnough) return true;
    return eligibleVisitCount() >= 2;
  }

  function canAutoOpen() {
    if (!autoEnabled || !pageEligible) return false;
    if (root.getAttribute('data-mm-nl-enabled') !== 'true') return false;
    if (subscribed) return false;
    if (dismissed()) return false;
    if (sessionAlreadyShown()) return false;
    if (root.classList.contains('is-open')) return false;
    if (!tabVisible()) return false;
    if (Date.now() < coolDownUntil) return false;
    if (overlayBlocked()) return false;
    if (formInteractionActive()) return false;
    if (activeMs < ACTIVE_MS) return false;
    if (!engagementMet()) return false;
    return true;
  }

  function startCoolDown() {
    coolDownUntil = Date.now() + COOLDOWN_MS;
  }

  function openPopup(opts) {
    opts = opts || {};
    if (root.classList.contains('is-open')) return;
    if (!opts.manual) {
      // Recheck immediately before opening (MM-011)
      if (!canAutoOpen()) return;
    } else {
      if (overlayBlocked() && opts.force !== true) {
        // Manual open still avoids colliding with another modal unless forced
        if (document.body.classList.contains('mm-search-open')) return;
      }
    }

    lastFocus = document.activeElement;
    root.classList.add('is-open');
    root.setAttribute('aria-hidden', 'false');
    if (!opts.manual) markSessionShown();

    var nodes = focusables();
    var target = root.querySelector('[data-mm-nl-input]') || nodes[0] || dialog;
    window.setTimeout(function () {
      if (target && typeof target.focus === 'function') target.focus();
    }, reducedMotion() ? 0 : 40);
  }

  function closePopup(persist) {
    if (!root.classList.contains('is-open')) return;
    root.classList.remove('is-open');
    root.setAttribute('aria-hidden', 'true');
    if (persist) {
      persistDismiss();
      markSessionShown();
    }
    startCoolDown();
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try {
        lastFocus.focus();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function onTick() {
    var blocked = overlayBlocked() || formInteractionActive() || !tabVisible();

    if (blocked) {
      if (!wasBlocked && (overlayBlocked() || formInteractionActive())) {
        // Entering a blocking overlay / form — when it clears, require cool-down
        wasBlocked = true;
      }
      return;
    }

    if (wasBlocked) {
      wasBlocked = false;
      startCoolDown();
      return;
    }

    if (!autoEnabled || !pageEligible) return;
    if (dismissed() || sessionAlreadyShown() || subscribed) return;

    if (tabVisible()) {
      activeMs += TICK_MS;
    }
    updateScrollFlag();

    if (canAutoOpen()) {
      openPopup({ manual: false });
      stopTicker();
    }
  }

  function startTicker() {
    if (tickTimer) return;
    tickTimer = window.setInterval(onTick, TICK_MS);
  }

  function stopTicker() {
    if (!tickTimer) return;
    window.clearInterval(tickTimer);
    tickTimer = null;
  }

  function onOverlaySignal() {
    wasBlocked = true;
    startCoolDown();
  }

  if (backdrop) {
    backdrop.addEventListener('click', function () {
      closePopup(true);
    });
  }

  closers.forEach(function (btn) {
    btn.addEventListener('click', function () {
      closePopup(true);
    });
  });

  openers.forEach(function (btn) {
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      openPopup({ manual: true, force: true });
    });
  });

  document.addEventListener('keydown', function (e) {
    if (!root.classList.contains('is-open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closePopup(true);
      return;
    }
    if (e.key !== 'Tab' || !dialog) return;
    var nodes = focusables();
    if (!nodes.length) return;
    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  if (form && submit) {
    form.addEventListener('submit', function () {
      submit.classList.add('is-loading');
      submit.setAttribute('disabled', 'disabled');
      submit.setAttribute('aria-busy', 'true');
      markSessionShown();
      persistDismiss();
    });
  }

  window.addEventListener(
    'scroll',
    function () {
      updateScrollFlag();
    },
    { passive: true }
  );

  document.addEventListener('visibilitychange', function () {
    if (!tabVisible()) {
      wasBlocked = true;
    } else if (wasBlocked) {
      // Resume after hide: cool-down so we don't pop immediately on tab return
      startCoolDown();
      wasBlocked = false;
    }
  });

  document.addEventListener('mm:overlay-open', onOverlaySignal);
  document.addEventListener('mm:overlay-close', onOverlaySignal);

  // Observe body class changes for menu/cart/search/quick-view
  if (typeof MutationObserver !== 'undefined') {
    var obs = new MutationObserver(function () {
      if (overlayBlocked()) {
        wasBlocked = true;
      }
    });
    obs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  }

  function init() {
    bumpEligibleVisit();
    updateScrollFlag();
    if (!autoEnabled || !pageEligible || dismissed() || sessionAlreadyShown() || subscribed) {
      return;
    }
    startTicker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
