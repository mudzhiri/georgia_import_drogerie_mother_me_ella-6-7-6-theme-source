/**
 * MOTHER & ME — single wishlist controller (localStorage key: wishlistItem).
 * Owns click handling so theme.js cannot double-toggle. Syncs every visible control.
 * MM-019: unique product-named labels, polite removal status, keyboard focus restore.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'wishlistItem';
  var HEARTBEAT_MS = 420;
  var syncTimer = null;
  var wishlistDomObserver = null;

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
      if (!on) stopHeartbeat(btn);
      btn.classList.toggle('wishlist-added', on);
      var pressed = on ? 'true' : 'false';
      if (btn.getAttribute('aria-pressed') !== pressed) btn.setAttribute('aria-pressed', pressed);
      var label = labelsFor(btn, on);
      if (label) {
        if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
        if (btn.getAttribute('title') !== label) btn.setAttribute('title', label);
        var text = btn.querySelector('.text');
        if (text && text.textContent !== label) text.textContent = label;
      }
    });

    document.querySelectorAll('[data-wishlist-count]').forEach(function (el) {
      var countText = String(list.length);
      if (el.textContent !== countText) el.textContent = countText;
      var bubble = el.closest('.wishlist-count-bubble');
      if (bubble) {
        if (list.length) bubble.removeAttribute('hidden');
        else bubble.setAttribute('hidden', '');
      }
    });
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function nextBeatToken(btn) {
    var token = String(Number(btn.getAttribute('data-mm-wl-beat') || '0') + 1);
    btn.setAttribute('data-mm-wl-beat', token);
    return token;
  }

  function stopHeartbeat(btn) {
    if (!btn) return;
    nextBeatToken(btn);
    btn.classList.remove('is-animating');
  }

  function startHeartbeat(btn) {
    if (!btn) return;
    if (prefersReducedMotion()) {
      stopHeartbeat(btn);
      return;
    }
    var token = nextBeatToken(btn);
    btn.classList.remove('is-animating');
    void btn.offsetWidth;
    btn.classList.add('is-animating');
    window.setTimeout(function () {
      if (btn.getAttribute('data-mm-wl-beat') !== token) return;
      btn.classList.remove('is-animating');
    }, HEARTBEAT_MS);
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

  function announceRemoval(emptyAfter) {
    var region = ensureStatusRegion();
    var removed =
      (window.wishlist && window.wishlist.removed_status) ||
      'პროდუქტი ამოშლილია ჩემი რჩეულებიდან.';
    var message = String(removed).replace(/\s+/g, ' ').trim();
    if (emptyAfter) {
      var empty = ((window.wishlist && window.wishlist.empty) || '').replace(/\s+/g, ' ').trim();
      if (empty) message = (message + ' ' + empty).trim();
    }
    region.textContent = '';
    region.textContent = message;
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

  function findFocusTarget(plan) {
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

    return target || null;
  }

  function restoreFocusAfterRemoval(plan) {
    if (!plan || !plan.keyboard) return;

    var settled = false;
    var observer = null;

    function finish(target) {
      if (settled) return;
      if (!target) return;
      if (!focusWithoutScroll(target) && document.activeElement !== target) return;
      settled = true;
      if (observer) observer.disconnect();
    }

    function tryRestore() {
      if (settled) return;
      finish(findFocusTarget(plan));
    }

    tryRestore();
    if (settled) return;

    observer = new MutationObserver(tryRestore);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.requestAnimationFrame(function () {
      tryRestore();
      window.requestAnimationFrame(tryRestore);
    });
  }

  function renderEmptyWishlist(wishlistContainer) {
    if (!wishlistContainer || !window.wishlist) return;
    wishlistContainer.classList.add('is-empty');
    var root = wishlistContainer.closest('[data-section-type="wishlist"]') || document;
    var emptyText = window.wishlist.empty || '';
    var continueText = window.wishlist.continue_shopping || '';
    var continueUrl =
      (window.routes && window.routes.collection_all) || '/collections/all';
    var kidsUrl = (root.getAttribute && root.getAttribute('data-wishlist-kids-url')) || '';
    var mamasUrl = (root.getAttribute && root.getAttribute('data-wishlist-mamas-url')) || '';
    var kidsLabel = (root.getAttribute && root.getAttribute('data-wishlist-kids-label')) || '';
    var mamasLabel = (root.getAttribute && root.getAttribute('data-wishlist-mamas-label')) || '';
    var linksHtml = '';
    if (kidsUrl && kidsLabel) {
      linksHtml += '<li><a class="mm-wishlist-empty__link" href="' + kidsUrl + '">' + kidsLabel + '</a></li>';
    }
    if (mamasUrl && mamasLabel) {
      linksHtml += '<li><a class="mm-wishlist-empty__link" href="' + mamasUrl + '">' + mamasLabel + '</a></li>';
    }
    wishlistContainer.innerHTML =
      '<div class="mm-wishlist-empty">' +
      '<p class="mm-wishlist-empty__text">' +
      emptyText +
      '</p>' +
      '<div class="mm-wishlist-empty__actions">' +
      '<a class="mm-wishlist-empty__btn button-continue" href="' +
      continueUrl +
      '">' +
      continueText +
      '</a></div>' +
      (linksHtml ? '<ul class="mm-wishlist-empty__links">' + linksHtml + '</ul>' : '') +
      '</div>';
    var footer = document.querySelector('[data-wishlist-footer]');
    if (footer) footer.style.display = 'none';
    if (window.mmWishlistShare && typeof window.mmWishlistShare.update === 'function') {
      window.mmWishlistShare.update();
    }
  }

  function watchWishlistDom() {
    if (!isWishlistPage() || wishlistDomObserver) return;
    var host = document.querySelector('[data-wishlist-container]');
    if (!host) return;
    wishlistDomObserver = new MutationObserver(function () {
      syncButtons(getList());
    });
    wishlistDomObserver.observe(host, { childList: true, subtree: true });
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
    var pageButtons = isWishlistPage() ? wishlistItemButtons() : [];
    var pageIndex = pageButtons.indexOf(btn);
    var keyboard = event.detail === 0;
    var focusPlan = null;
    var emptyAfter = false;

    if (!adding && isWishlistPage()) {
      var nextBtn = pageIndex >= 0 ? pageButtons[pageIndex + 1] : null;
      var prevBtn = pageIndex > 0 ? pageButtons[pageIndex - 1] : null;
      emptyAfter = list.length === 1;
      focusPlan = {
        keyboard: keyboard,
        index: pageIndex,
        nextHandle: nextBtn ? nextBtn.getAttribute('data-wishlist-handle') : '',
        prevHandle: prevBtn ? prevBtn.getAttribute('data-wishlist-handle') : '',
        emptyAfter: emptyAfter
      };
    }

    if (adding) list.push(handle);
    else list.splice(idx, 1);

    if (!writeList(list)) {
      /* Storage blocked — do not pretend success */
      stopHeartbeat(btn);
      syncButtons(getList());
      return;
    }

    syncButtons(list);

    if (adding) {
      startHeartbeat(btn);
      document.dispatchEvent(
        new CustomEvent('addwishlistitem', { detail: { handle: handle }, bubbles: true })
      );
    } else {
      stopHeartbeat(btn);
      var card = document.querySelector('[data-wishlist-added="wishlist-' + id + '"]');
      if (card) {
        var product = card.closest ? card.closest('.product') : null;
        if (product) product.remove();
        else card.remove();
      }
      document.dispatchEvent(new CustomEvent('updatepagination', { bubbles: true }));

      if (isWishlistPage()) {
        announceRemoval(emptyAfter);
      }
    }

    document.dispatchEvent(new CustomEvent('updatewishlistmail', { bubbles: true }));

    var wishlistContainer = document.querySelector('[data-wishlist-container]');
    if (wishlistContainer && list.length === 0 && window.wishlist) {
      renderEmptyWishlist(wishlistContainer);
    }

    if (focusPlan) {
      restoreFocusAfterRemoval(focusPlan);
    }
  }

  function init() {
    var list = getList();
    writeList(list);
    syncButtons(list);
    if (isWishlistPage()) {
      ensureStatusRegion();
      watchWishlistDom();
    }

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

    /* Backup re-sync if a late theme script paints wishlist classes. */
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
