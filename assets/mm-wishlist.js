/**
 * MOTHER & ME — single wishlist controller (localStorage key: wishlistItem).
 * Owns click handling so theme.js cannot double-toggle. Syncs every visible control.
 * MM-019: unique product-named labels, polite removal status, keyboard focus restore.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'wishlistItem';
  var syncTimer = null;

  function readRaw() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      return JSON.parse(raw);
    } catch (e) {
      return [];
    }
  }

  function normalizeList(raw) {
    var list = Array.isArray(raw) ? raw : [];
    var out = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var handle = '';
      if (typeof item === 'string') handle = item;
      else if (item && typeof item === 'object' && item.handle) handle = String(item.handle);
      handle = (handle || '').trim();
      if (!handle || seen[handle]) continue;
      seen[handle] = true;
      out.push(handle);
    }
    return out;
  }

  function writeList(list) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      return false;
    }
  }

  function getList() {
    return normalizeList(readRaw());
  }

  function productTitleFor(btn) {
    var titled = (btn.getAttribute('data-mm-wl-title') || '').trim();
    if (titled) return titled;
    var card =
      btn.closest('[data-product-title], .product, [data-mm-product-card], .mm-product-card, article') ||
      btn.parentElement;
    if (!card) return '';
    var fromData = card.getAttribute('data-product-title') || card.getAttribute('data-mm-wl-title');
    if (fromData) return String(fromData).trim();
    var titleEl = card.querySelector('[data-product-title], .card__heading, .mm-product-card__title, .card-title, a[aria-label]');
    if (!titleEl) return '';
    return (titleEl.getAttribute('data-product-title') || titleEl.getAttribute('aria-label') || titleEl.textContent || '').trim();
  }

  function namedLabel(base, title) {
    var cleanTitle = (title || '').trim();
    if (!base) return cleanTitle;
    if (!cleanTitle) return base;
    if (base.indexOf(cleanTitle) !== -1) return base;
    return base + ': ' + cleanTitle;
  }

  function labelsFor(btn, on) {
    var title = productTitleFor(btn);
    var add =
      btn.getAttribute('data-mm-wl-add') ||
      (window.wishlist && window.wishlist.add) ||
      btn.getAttribute('title') ||
      '';
    var remove =
      btn.getAttribute('data-mm-wl-remove') ||
      (window.wishlist && window.wishlist.remove) ||
      add;
    if (title) {
      if (!btn.getAttribute('data-mm-wl-add')) add = namedLabel(add, title);
      if (!btn.getAttribute('data-mm-wl-remove') || (btn.getAttribute('data-mm-wl-remove') || '').indexOf(title) === -1) {
        remove = namedLabel(remove, title);
      }
    }
    return on ? remove : add;
  }

  function syncButtons(list) {
    document.querySelectorAll('[data-wishlist][data-wishlist-handle]').forEach(function (btn) {
      var handle = btn.getAttribute('data-wishlist-handle');
      var on = list.indexOf(handle) !== -1;
      btn.classList.toggle('wishlist-added', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      var label = labelsFor(btn, on);
      if (label) {
        btn.setAttribute('aria-label', label);
        btn.setAttribute('title', label);
        var text = btn.querySelector('.text');
        if (text) text.textContent = label;
      }
    });

    document.querySelectorAll('[data-wishlist-count]').forEach(function (el) {
      el.textContent = String(list.length);
      var bubble = el.closest('.wishlist-count-bubble');
      if (bubble) {
        if (list.length) bubble.removeAttribute('hidden');
        else bubble.setAttribute('hidden', '');
      }
    });
  }

  function scheduleSync() {
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(function () {
      var list = getList();
      writeList(list);
      syncButtons(list);
    }, 40);
  }

  function isWishlistPage() {
    return !!document.querySelector('[data-section-type="wishlist"], [data-wishlist-container]');
  }

  function ensureStatusRegion() {
    var region = document.querySelector('[data-mm-wishlist-status]');
    if (region) return region;
    region = document.createElement('div');
    region.className = 'visually-hidden';
    region.setAttribute('data-mm-wishlist-status', '');
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    region.setAttribute('aria-atomic', 'true');
    var host = document.querySelector('[data-section-type="wishlist"]') || document.body;
    host.insertBefore(region, host.firstChild);
    return region;
  }

  function announceRemoval(title) {
    var region = ensureStatusRegion();
    var template =
      (window.wishlist && window.wishlist.removed_status) ||
      'პროდუქტი __TITLE__ სურვილების სიიდან ამოიშალა';
    var message = String(template).split('__TITLE__').join(title || '');
    region.textContent = '';
    region.textContent = message.replace(/\s+/g, ' ').trim();
  }

  function wishlistItemButtons() {
    var container = document.querySelector('[data-wishlist-container]');
    var root = container || document;
    return Array.prototype.slice.call(
      root.querySelectorAll('[data-wishlist][data-wishlist-handle]')
    );
  }

  function emptyCta() {
    return (
      document.querySelector('[data-wishlist-container] .button-continue') ||
      document.querySelector('[data-wishlist-container] .mm-wishlist-empty__btn') ||
      document.querySelector('.mm-wishlist-empty__btn') ||
      document.querySelector('.button-continue')
    );
  }

  function focusWithoutScroll(el) {
    if (!el || typeof el.focus !== 'function') return false;
    try {
      el.focus({ preventScroll: true });
    } catch (e) {
      el.focus();
    }
    return document.activeElement === el;
  }

  function restoreFocusAfterRemoval(plan) {
    if (!plan || !plan.keyboard) return;

    var buttons = wishlistItemButtons();
    var target = null;

    if (plan.emptyAfter) {
      target = emptyCta();
    } else if (buttons.length) {
      if (plan.nextHandle) {
        target = buttons.find(function (btn) {
          return btn.getAttribute('data-wishlist-handle') === plan.nextHandle;
        });
      }
      if (!target && plan.prevHandle) {
        target = buttons.find(function (btn) {
          return btn.getAttribute('data-wishlist-handle') === plan.prevHandle;
        });
      }
      if (!target) {
        var idx = Math.min(Math.max(plan.index, 0), buttons.length - 1);
        target = buttons[idx];
      }
    } else {
      target = emptyCta();
    }

    if (!target) return;
    focusWithoutScroll(target);
  }

  function renderEmptyWishlist(wishlistContainer) {
    if (!wishlistContainer || !window.wishlist) return;
    wishlistContainer.classList.add('is-empty');
    var emptyText = window.wishlist.empty || '';
    var continueText = window.wishlist.continue_shopping || '';
    var continueUrl =
      (window.routes && window.routes.collection_all) || '/collections/all';
    wishlistContainer.innerHTML =
      '<div class="mm-wishlist-empty" role="status">' +
      '<p class="mm-wishlist-empty__text">' +
      emptyText +
      '</p>' +
      '<div class="mm-wishlist-empty__actions">' +
      '<a class="mm-wishlist-empty__btn button-continue" href="' +
      continueUrl +
      '">' +
      continueText +
      '</a></div></div>';
    var footer = document.querySelector('[data-wishlist-footer]');
    if (footer) footer.style.display = 'none';
  }

  function onClick(event) {
    var btn = event.target.closest('[data-wishlist][data-wishlist-handle]');
    if (!btn) return;

    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();

    var handle = btn.getAttribute('data-wishlist-handle');
    var id = btn.getAttribute('data-product-id');
    var list = getList();
    var idx = list.indexOf(handle);
    var adding = idx === -1;
    var title = productTitleFor(btn);
    var pageButtons = isWishlistPage() ? wishlistItemButtons() : [];
    var pageIndex = pageButtons.indexOf(btn);
    var keyboard = event.detail === 0;
    var focusPlan = null;

    if (!adding && isWishlistPage()) {
      var nextBtn = pageIndex >= 0 ? pageButtons[pageIndex + 1] : null;
      var prevBtn = pageIndex > 0 ? pageButtons[pageIndex - 1] : null;
      focusPlan = {
        keyboard: keyboard,
        index: pageIndex,
        nextHandle: nextBtn ? nextBtn.getAttribute('data-wishlist-handle') : '',
        prevHandle: prevBtn ? prevBtn.getAttribute('data-wishlist-handle') : '',
        emptyAfter: list.length === 1
      };
    }

    if (adding) list.push(handle);
    else list.splice(idx, 1);

    if (!writeList(list)) {
      /* Storage blocked — do not pretend success */
      syncButtons(getList());
      return;
    }

    syncButtons(list);

    if (adding) {
      btn.classList.add('is-animating');
      window.setTimeout(function () {
        btn.classList.remove('is-animating');
      }, 280);
      document.dispatchEvent(
        new CustomEvent('addwishlistitem', { detail: { handle: handle }, bubbles: true })
      );
    } else {
      var card = document.querySelector('[data-wishlist-added="wishlist-' + id + '"]');
      if (card) {
        var product = card.closest ? card.closest('.product') : null;
        if (product) product.remove();
        else card.remove();
      }
      document.dispatchEvent(new CustomEvent('updatepagination', { bubbles: true }));

      if (isWishlistPage()) {
        announceRemoval(title);
      }
    }

    document.dispatchEvent(new CustomEvent('updatewishlistmail', { bubbles: true }));

    var wishlistContainer = document.querySelector('[data-wishlist-container]');
    if (wishlistContainer && list.length === 0 && window.wishlist) {
      renderEmptyWishlist(wishlistContainer);
    }

    if (focusPlan) {
      window.requestAnimationFrame(function () {
        restoreFocusAfterRemoval(focusPlan);
      });
    }
  }

  function init() {
    var list = getList();
    writeList(list);
    syncButtons(list);
    if (isWishlistPage()) ensureStatusRegion();

    document.addEventListener('click', onClick, true);
    document.addEventListener('shopify:section:load', scheduleSync);
    document.addEventListener('mm:collection:updated', scheduleSync);
    document.addEventListener('mm:filters:updated', scheduleSync);
    document.addEventListener('addwishlistitem', scheduleSync);
    document.addEventListener('updatepagination', scheduleSync);
    window.addEventListener('load', scheduleSync);
    window.addEventListener('storage', function (e) {
      if (e.key === STORAGE_KEY) scheduleSync();
    });

    /* Re-sync after theme.js paints wishlist classes from the same storage key. */
    window.setTimeout(scheduleSync, 120);
    window.setTimeout(scheduleSync, 600);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.mmWishlist = {
    getList: getList,
    sync: function () {
      syncButtons(getList());
    }
  };
})();
