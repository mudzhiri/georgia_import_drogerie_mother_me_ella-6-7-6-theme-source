/**
 * MOTHER & ME — cart drawer a11y, race-safe qty updates, checkout gate.
 * MM-014: unified opener semantics, inert closed state, focus restore.
 * Uses existing Shopify cart change/remove APIs; does not replace checkout.
 */
(function () {
  'use strict';

  const DRAWER_ID = 'halo-cart-sidebar';
  const OPEN_CLASS = 'cart-sidebar-show';
  const UPDATING_CLASS = 'mm-cart-updating';
  const TRIGGER_SEL = '[data-cart-sidebar]';
  const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  let lastActiveElement = null;
  let scrollY = 0;
  let previouslyPatched = false;
  let requestSeq = 0;
  let lastAppliedSeq = 0;
  /** @type {Map<string, number>} */
  const pendingByLine = new Map();
  let inFlight = 0;
  let lastItemRow = null;
  let openingFromApi = false;

  function drawer() {
    return document.getElementById(DRAWER_ID);
  }

  function isOpen() {
    return document.body.classList.contains(OPEN_CLASS);
  }

  function setInert(el, inert) {
    if (!el) return;
    try {
      el.inert = !!inert;
    } catch (_) {
      if (inert) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    }
  }

  function cartLabel() {
    return (
      (window.cartStrings && window.cartStrings.mm_cart_label) ||
      'კალათა'
    );
  }

  function allTriggers() {
    return Array.prototype.slice.call(document.querySelectorAll(TRIGGER_SEL));
  }

  function syncTriggerExpanded(expanded) {
    allTriggers().forEach(function (el) {
      el.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    });
  }

  function enhanceTrigger(el) {
    if (!(el instanceof HTMLElement)) return;
    el.removeAttribute('aria-disabled');
    if (el.getAttribute('role') === 'link' && !el.getAttribute('href')) {
      el.removeAttribute('role');
    }
    el.setAttribute('aria-haspopup', 'dialog');
    el.setAttribute('aria-controls', DRAWER_ID);
    el.setAttribute('aria-expanded', isOpen() ? 'true' : 'false');
    if (!el.getAttribute('aria-label') && !el.querySelector('.visually-hidden')) {
      el.setAttribute('aria-label', cartLabel());
    }
    // Space activates links that open the drawer (Enter already fires click)
    if (el.tagName === 'A' && el.getAttribute('href') && !el.dataset.mmCartSpaceBound) {
      el.dataset.mmCartSpaceBound = '1';
      el.addEventListener('keydown', function (event) {
        if (event.key !== ' ' && event.key !== 'Spacebar') return;
        event.preventDefault();
        el.click();
      });
    }
  }

  function enhanceAllTriggers() {
    allTriggers().forEach(enhanceTrigger);
  }

  function rememberOpener(el) {
    if (!el || !(el instanceof HTMLElement)) return;
    if (el.closest && el.closest('#' + DRAWER_ID)) return;
    lastActiveElement = el.closest(TRIGGER_SEL) || el;
  }

  function announce(message) {
    const live =
      document.getElementById('cart-live-region-text') ||
      document.getElementById('mm-cart-drawer-live');
    if (!live || !message) return;
    live.textContent = '';
    window.requestAnimationFrame(() => {
      live.textContent = message;
    });
  }

  function syncUpdatingUi() {
    const el = drawer();
    const busy = inFlight > 0 || pendingByLine.size > 0;
    if (el) {
      el.classList.toggle(UPDATING_CLASS, busy);
      el.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
    document.querySelectorAll('[data-mm-checkout], #cart-sidebar-checkout').forEach((btn) => {
      if (!(btn instanceof HTMLElement)) return;
      if (busy) {
        btn.setAttribute('aria-disabled', 'true');
        btn.classList.add('is-mm-waiting');
      } else {
        btn.removeAttribute('aria-disabled');
        btn.classList.remove('is-mm-waiting');
      }
    });
    if (busy) {
      announce(
        (window.cartStrings && window.cartStrings.mm_updating) ||
          'კალათა ახლდება…'
      );
    }
  }

  function clearItemErrors() {
    const el = drawer();
    if (!el) return;
    el.querySelectorAll('.mm-cart-item-error').forEach((node) => {
      node.hidden = true;
      node.textContent = '';
    });
  }

  function showItemError(message, row) {
    const target = row || lastItemRow;
    if (!target) {
      if (typeof window.showWarning === 'function') window.showWarning(message);
      return;
    }
    let err = target.querySelector('.mm-cart-item-error');
    if (!err) {
      err = document.createElement('p');
      err.className = 'mm-cart-item-error';
      err.setAttribute('role', 'alert');
      target.appendChild(err);
    }
    err.textContent = message;
    err.hidden = false;
    err.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function getFocusable(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE)).filter(function (node) {
      if (node.hasAttribute('disabled')) return false;
      if (node.getAttribute('aria-hidden') === 'true') return false;
      if (node.closest('[inert]')) return false;
      const style = window.getComputedStyle(node);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      return node.offsetParent !== null || style.position === 'fixed';
    });
  }

  function lockScroll() {
    scrollY = window.scrollY || window.pageYOffset || 0;
    document.documentElement.style.setProperty('--mm-cart-scroll-y', `${scrollY}px`);
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
  }

  function unlockScroll() {
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    document.documentElement.style.removeProperty('--mm-cart-scroll-y');
    window.scrollTo(0, scrollY);
  }

  function applyClosedA11y(el) {
    if (!el) return;
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    setInert(el, true);
    syncTriggerExpanded(false);
  }

  function applyOpenA11y(el) {
    if (!el) return;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-hidden', 'false');
    setInert(el, false);
    const title = el.querySelector('#mm-cart-drawer-title, .halo-sidebar-header .title');
    if (title) {
      if (!title.id) title.id = 'mm-cart-drawer-title';
      el.setAttribute('aria-labelledby', title.id);
      el.removeAttribute('aria-label');
    } else if (!el.getAttribute('aria-label')) {
      el.setAttribute('aria-label', cartLabel());
    }
    syncTriggerExpanded(true);
  }

  function onOpen() {
    const el = drawer();
    if (!el) return;
    if (window.mmA11yOverlays) window.mmA11yOverlays.closeOthers('cart');
    document.dispatchEvent(new CustomEvent('mm:overlay-open', { detail: { which: 'cart' } }));

    // Prefer opener captured on pointer/keyboard; else activeElement outside drawer
    if (!lastActiveElement || (lastActiveElement.closest && lastActiveElement.closest('#' + DRAWER_ID))) {
      const active = document.activeElement;
      if (active && active !== document.body && !(active.closest && active.closest('#' + DRAWER_ID))) {
        lastActiveElement = active.closest(TRIGGER_SEL) || active;
      }
    }

    applyOpenA11y(el);
    const closeBtn = el.querySelector('[data-close-cart-sidebar]');
    if (closeBtn && !closeBtn.getAttribute('aria-label')) {
      closeBtn.setAttribute('aria-label', 'დახურვა');
    }
    if (!document.getElementById('mm-cart-drawer-live')) {
      const live = document.createElement('p');
      live.id = 'mm-cart-drawer-live';
      live.className = 'visually-hidden';
      live.setAttribute('aria-live', 'polite');
      live.setAttribute('role', 'status');
      el.prepend(live);
    }
    lockScroll();
    // Wait for CSS visibility/transform after cart-sidebar-show (matches MM-009 menu timing)
    window.setTimeout(function () {
      const focusTarget = closeBtn || getFocusable(el)[0] || el;
      if (focusTarget && typeof focusTarget.focus === 'function') {
        try {
          focusTarget.focus({ preventScroll: true });
        } catch (_) {
          focusTarget.focus();
        }
      }
    }, 40);
  }

  function onClose() {
    const el = drawer();
    const restore = lastActiveElement;
    // Inert first so focus cannot linger on hidden controls
    applyClosedA11y(el);
    unlockScroll();
    clearItemErrors();
    document.dispatchEvent(new CustomEvent('mm:overlay-close', { detail: { which: 'cart' } }));

    window.requestAnimationFrame(function () {
      if (restore && typeof restore.focus === 'function' && document.contains(restore)) {
        try {
          restore.focus({ preventScroll: true });
        } catch (_) {
          restore.focus();
        }
      } else if (document.body && typeof document.body.focus === 'function') {
        document.body.tabIndex = -1;
        document.body.focus({ preventScroll: true });
      }
      lastActiveElement = null;
    });
  }

  function closeDrawer() {
    if (!isOpen()) return;
    document.body.classList.remove(OPEN_CLASS);
  }

  function openDrawer(opener) {
    if (document.body.classList.contains('template-cart')) return;
    if (opener) rememberOpener(opener);
    openingFromApi = true;
    if (!isOpen()) {
      document.body.classList.add(OPEN_CLASS);
    } else {
      onOpen();
    }
    // Refresh cart contents like theme initSidebarCart
    if (window.Shopify && typeof window.Shopify.getCart === 'function' && window.halo && typeof window.halo.updateSidebarCart === 'function') {
      window.Shopify.getCart(function (cart) {
        window.halo.updateSidebarCart(cart);
      });
    }
    window.setTimeout(function () {
      openingFromApi = false;
    }, 0);
  }

  function handleKeydown(event) {
    if (!isOpen()) return;
    const el = drawer();
    if (!el) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeDrawer();
      return;
    }

    if (event.key !== 'Tab') return;
    const nodes = getFocusable(el);
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function bindOpenerCapture() {
    // Capture opener before theme.js toggles the class (bubble)
    document.addEventListener(
      'pointerdown',
      function (event) {
        const trigger = event.target.closest && event.target.closest(TRIGGER_SEL);
        if (trigger) rememberOpener(trigger);
      },
      true
    );
    document.addEventListener(
      'click',
      function (event) {
        const trigger = event.target.closest && event.target.closest(TRIGGER_SEL);
        if (trigger) rememberOpener(trigger);
      },
      true
    );
    document.addEventListener(
      'keydown',
      function (event) {
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
        const trigger = event.target.closest && event.target.closest(TRIGGER_SEL);
        if (!trigger) return;
        rememberOpener(trigger);
        // Buttons activate natively; anchors with Space handled in enhanceTrigger
      },
      true
    );
  }

  function findItemRow(from) {
    return from && from.closest ? from.closest('.previewCartItem') : null;
  }

  function lineKey(index) {
    return String(index);
  }

  function flushPending(callback) {
    if (!pendingByLine.size) {
      syncUpdatingUi();
      return;
    }
    // Process one pending line at a time (latest qty wins per line).
    const entry = pendingByLine.entries().next().value;
    if (!entry) return;
    const [key, quantity] = entry;
    pendingByLine.delete(key);
    mmFetchUpdate(Number(key), quantity, callback, lastItemRow);
  }

  function mmFetchUpdate(line, quantity, callback, itemRow) {
    const routes = window.routes || {};
    const changeUrl = routes.cart_change_url || '/cart/change.js';
    const seq = ++requestSeq;
    const body = JSON.stringify({
      line: line,
      quantity: quantity,
      sections_url: window.location.pathname,
    });
    const config =
      typeof window.fetchConfig === 'function'
        ? window.fetchConfig()
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          };

    inFlight += 1;
    syncUpdatingUi();
    if (itemRow) lastItemRow = itemRow;
    clearItemErrors();

    fetch(changeUrl, Object.assign({}, config, { body: body }))
      .then((response) => response.text())
      .then((state) => {
        const parsedState = JSON.parse(state);
        inFlight = Math.max(0, inFlight - 1);

        if (parsedState.errors) {
          const message =
            typeof parsedState.errors === 'string'
              ? parsedState.errors
              : (window.cartStrings && window.cartStrings.error) || String(parsedState.errors);
          showItemError(message, itemRow);
          document.dispatchEvent(
            new CustomEvent('mm:cart-qty-rejected', {
              detail: { row: itemRow, message: message, index: line }
            })
          );
          syncUpdatingUi();
          flushPending(callback);
          return;
        }

        // Stale responses must not overwrite newer applied state in the UI.
        if (seq < lastAppliedSeq) {
          syncUpdatingUi();
          flushPending(callback);
          return;
        }
        lastAppliedSeq = seq;

        if (typeof callback === 'function') {
          callback(parsedState);
        } else if (typeof Shopify.onCartUpdate === 'function') {
          Shopify.onCartUpdate(parsedState);
        }

        syncUpdatingUi();
        flushPending(callback);
      })
      .catch((e) => {
        console.error(e);
        inFlight = Math.max(0, inFlight - 1);
        showItemError(
          (window.cartStrings && window.cartStrings.error) ||
            'კალათის განახლებისას მოხდა შეცდომა. სცადეთ თავიდან.'
        );
        syncUpdatingUi();
        flushPending(callback);
      });
  }

  function queueOrSend(line, quantity, callback, itemRow) {
    const key = lineKey(line);
    if (inFlight > 0) {
      pendingByLine.set(key, quantity);
      syncUpdatingUi();
      return;
    }
    mmFetchUpdate(line, quantity, callback, itemRow);
  }

  function patchCartMutations() {
    if (previouslyPatched || !window.Shopify) return;
    previouslyPatched = true;

    const origChange = Shopify.changeItem;
    const origRemove = Shopify.removeItem;

    Shopify.changeItem = function (variant_id, quantity, index, callback) {
      if (!isOpen()) {
        return origChange.call(this, variant_id, quantity, index, callback);
      }
      const qty = Number(quantity);
      if (!Number.isFinite(qty) || qty < 0 || !Number.isInteger(qty)) {
        showItemError(
          (window.cartStrings && window.cartStrings.quantityError) ||
            (window.cartStrings && window.cartStrings.error) ||
            'Invalid quantity'
        );
        return;
      }
      queueOrSend(index, qty, callback, lastItemRow);
    };

    Shopify.removeItem = function (variant_id, index, callback) {
      if (!isOpen()) {
        return origRemove.call(this, variant_id, index, callback);
      }
      queueOrSend(index, 0, callback, lastItemRow);
    };
  }

  function waitForIdle() {
    return new Promise((resolve) => {
      const tick = () => {
        if (inFlight === 0 && pendingByLine.size === 0) {
          resolve();
          return;
        }
        window.setTimeout(tick, 50);
      };
      tick();
    });
  }

  function bindCheckoutGate() {
    document.addEventListener(
      'click',
      (event) => {
        const btn = event.target.closest('#cart-sidebar-checkout, [data-mm-checkout]');
        if (!btn) return;
        if (!isOpen() && !btn.closest('#halo-cart-sidebar')) return;

        event.preventDefault();
        event.stopPropagation();

        if (btn.hasAttribute('disabled')) return;

        const href = btn.getAttribute('data-href') || '/checkout';
        const go = () => {
          window.location = href;
        };

        if (inFlight > 0 || pendingByLine.size > 0) {
          announce(
            (window.cartStrings && window.cartStrings.mm_checkout_wait) ||
              'გთხოვთ, დაელოდოთ კალათის განახლებას'
          );
          waitForIdle().then(go);
          return;
        }
        go();
      },
      true
    );
  }

  function bindItemActionTracking() {
    document.addEventListener(
      'click',
      (event) => {
        if (!isOpen()) return;
        const row = findItemRow(event.target);
        if (!row) return;
        if (
          event.target.closest('[data-cart-remove]') ||
          event.target.closest('.btn-quantity') ||
          event.target.closest('[data-cart-quantity]')
        ) {
          lastItemRow = row;
        }
      },
      true
    );

    document.addEventListener(
      'change',
      (event) => {
        if (!isOpen()) return;
        if (!event.target.matches('[data-cart-quantity]')) return;
        lastItemRow = findItemRow(event.target);
      },
      true
    );
  }

  function observeBodyClass() {
    let wasOpen = isOpen();
    if (wasOpen) onOpen();
    else applyClosedA11y(drawer());

    const observer = new MutationObserver(() => {
      const open = isOpen();
      if (open && !wasOpen) onOpen();
      if (!open && wasOpen) onClose();
      wasOpen = open;
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  function syncPreviewPad() {
    const hasBar = !!(
      window.Shopify?.designMode ||
      document.getElementById('PBarNextFrameWrapper') ||
      document.getElementById('PreviewBarButton') ||
      document.querySelector('iframe#PBarNextFrame') ||
      document.querySelector('[data-preview-bar]')
    );
    document.body.classList.toggle('mm-theme-preview', hasBar);
  }

  function init() {
    patchCartMutations();
    bindItemActionTracking();
    bindCheckoutGate();
    bindOpenerCapture();
    enhanceAllTriggers();
    observeBodyClass();
    document.addEventListener('keydown', handleKeydown);
    syncPreviewPad();
    window.setTimeout(syncPreviewPad, 800);
    document.addEventListener('shopify:section:load', enhanceAllTriggers);

    document.addEventListener('cart-update', () => {
      inFlight = 0;
      pendingByLine.clear();
      syncUpdatingUi();
      clearItemErrors();
      // Sidebar HTML may re-render — keep closed inert if still closed
      if (!isOpen()) applyClosedA11y(drawer());
      enhanceAllTriggers();
    });

    window.mmCartBusy = {
      isBusy: () => inFlight > 0 || pendingByLine.size > 0,
      waitForIdle,
    };

    window.mmCartDrawer = {
      open: openDrawer,
      close: closeDrawer,
      isOpen: isOpen,
      enhanceTriggers: enhanceAllTriggers,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
