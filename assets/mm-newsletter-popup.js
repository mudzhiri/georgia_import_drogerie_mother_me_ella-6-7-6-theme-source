/**
 * MOTHER & ME — newsletter popup open/close + dismiss persistence
 */
(function () {
  'use strict';

  var root = document.querySelector('[data-mm-nl]');
  if (!root) return;

  var storageKey = root.getAttribute('data-mm-nl-key') || 'mm-nl-dismissed';
  var delayMs = parseInt(root.getAttribute('data-mm-nl-delay') || '3500', 10);
  var days = parseInt(root.getAttribute('data-mm-nl-days') || '14', 10);
  var backdrop = root.querySelector('[data-mm-nl-backdrop]');
  var dialog = root.querySelector('[data-mm-nl-dialog]');
  var openers = document.querySelectorAll('[data-mm-nl-open]');
  var closers = root.querySelectorAll('[data-mm-nl-close]');
  var form = root.querySelector('form.mm-nl__form');
  var submit = root.querySelector('[data-mm-nl-submit]');
  var lastFocus = null;
  var openTimer = null;

  function reducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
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

  function focusables() {
    if (!dialog) return [];
    return Array.prototype.slice.call(
      dialog.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(function (el) {
      return el.offsetParent !== null || el === document.activeElement;
    });
  }

  function searchIsOpen() {
    return (
      document.body.classList.contains('mm-search-open') ||
      document.documentElement.classList.contains('mm-search-open')
    );
  }

  function openPopup(opts) {
    opts = opts || {};
    if (root.classList.contains('is-open')) return;
    // MM-010: never steal focus while the shared search panel is active
    if (searchIsOpen()) return;
    lastFocus = document.activeElement;
    root.classList.add('is-open');
    root.setAttribute('aria-hidden', 'false');
    var nodes = focusables();
    var target = root.querySelector('[data-mm-nl-input]') || nodes[0] || dialog;
    window.setTimeout(function () {
      if (target && typeof target.focus === 'function') target.focus();
    }, reducedMotion() ? 0 : 40);
    if (opts.persist === false) return;
  }

  function closePopup(persist) {
    if (!root.classList.contains('is-open')) return;
    root.classList.remove('is-open');
    root.setAttribute('aria-hidden', 'true');
    if (persist) persistDismiss();
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try {
        lastFocus.focus();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function scheduleAutoOpen() {
    if (dismissed()) return;
    if (root.getAttribute('data-mm-nl-enabled') !== 'true') return;
    var wait = reducedMotion() ? Math.min(delayMs, 400) : delayMs;
    openTimer = window.setTimeout(function () {
      if (searchIsOpen()) {
        scheduleAutoOpen();
        return;
      }
      openPopup();
    }, Math.max(0, wait));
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
      if (openTimer) window.clearTimeout(openTimer);
      openPopup({ persist: false });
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
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleAutoOpen);
  } else {
    scheduleAutoOpen();
  }
})();
