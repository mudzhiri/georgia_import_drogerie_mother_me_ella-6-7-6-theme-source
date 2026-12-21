/**
 * MOTHER & ME — exclusive overlays + background inert while a modal is open.
 * Coordinates menu / search / cart / filters without replacing their own logic.
 *
 * MM-016.1: filter panel lives inside MainContent with the product grid. Body-child
 * inert alone is not enough — siblings along the dialog→body path must be inerted.
 * Do not inert ancestors of the open dialog. Preserve prior inert state on restore.
 * Keep the filter backdrop (overlay) interactive alongside the dialog.
 */
(function () {
  'use strict';

  const OVERLAYS = {
    menu: 'menu_open',
    cart: 'cart-sidebar-show',
    search: 'mm-search-open',
    filters: 'mm-filters-open',
  };

  /** @type {{ el: Element, wasInert: boolean, ariaHiddenOwned: boolean }[]} */
  let inertNodes = [];
  let scheduled = 0;

  function filtersOpen() {
    return !!document.querySelector('.mm-filters.is-panel-open, [data-mm-filters].is-panel-open');
  }

  function searchOpen() {
    return (
      document.body.classList.contains(OVERLAYS.search) ||
      document.documentElement.classList.contains(OVERLAYS.search)
    );
  }

  function filterDialogParts() {
    const root = document.querySelector('.mm-filters.is-panel-open, [data-mm-filters].is-panel-open');
    if (!root) return [];
    const parts = [];
    const panel = root.querySelector('[data-mm-filters-panel]');
    const overlay = root.querySelector('[data-mm-filters-overlay]');
    if (panel) parts.push(panel);
    // Backdrop must stay clickable; treat it as part of the open dialog shell.
    if (overlay) parts.push(overlay);
    return parts;
  }

  function dialogRoots() {
    const roots = [];
    if (document.body.classList.contains(OVERLAYS.menu)) {
      const menu = document.getElementById('navigation-mobile');
      if (menu) roots.push(menu);
    }
    if (document.body.classList.contains(OVERLAYS.cart)) {
      const cart = document.getElementById('halo-cart-sidebar');
      if (cart) roots.push(cart);
    }
    if (searchOpen()) {
      const search = document.getElementById('mm-search-panel');
      if (search) roots.push(search);
    }
    if (filtersOpen()) {
      filterDialogParts().forEach((part) => roots.push(part));
    }
    return roots;
  }

  function isAnyOpen() {
    return (
      document.body.classList.contains(OVERLAYS.menu) ||
      document.body.classList.contains(OVERLAYS.cart) ||
      searchOpen() ||
      filtersOpen()
    );
  }

  function shouldSkip(el) {
    if (!el || el.nodeType !== 1) return true;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'TEMPLATE') return true;
    if (el.id && /PBar|preview/i.test(el.id)) return true;
    return false;
  }

  function isProtectedDialogNode(el, roots) {
    if (!el) return false;
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      if (el === root || root.contains(el) || el.contains(root)) return true;
    }
    return false;
  }

  function readInert(el) {
    try {
      if (el.inert) return true;
    } catch (_) {}
    return el.hasAttribute('inert');
  }

  function writeInert(el, value) {
    try {
      el.inert = !!value;
    } catch (_) {
      if (value) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    }
  }

  function markInert(el) {
    if (!el) return;
    for (let i = 0; i < inertNodes.length; i++) {
      if (inertNodes[i].el === el) return;
    }
    const wasInert = readInert(el);
    writeInert(el, true);
    let ariaHiddenOwned = false;
    if (!el.hasAttribute('aria-hidden')) {
      el.setAttribute('aria-hidden', 'true');
      el.dataset.mmA11yAriaHidden = '1';
      ariaHiddenOwned = true;
    }
    inertNodes.push({ el, wasInert, ariaHiddenOwned });
  }

  function clearInert() {
    inertNodes.forEach((entry) => {
      const el = entry.el;
      if (!el) return;
      if (!entry.wasInert) {
        writeInert(el, false);
      } else {
        writeInert(el, true);
      }
      if (
        entry.ariaHiddenOwned &&
        el.getAttribute('aria-hidden') === 'true' &&
        el.dataset.mmA11yAriaHidden === '1'
      ) {
        el.removeAttribute('aria-hidden');
        delete el.dataset.mmA11yAriaHidden;
      }
    });
    inertNodes = [];
  }

  /**
   * Inert every sibling of the dialog and of each ancestor up to <body>.
   * Ancestors themselves stay interactive so the open dialog remains reachable.
   * Other open-dialog roots (e.g. filter backdrop) are never inerted.
   */
  function inertSiblingsAlongPath(dialog, roots) {
    let node = dialog;
    while (node && node !== document.body) {
      const parent = node.parentElement;
      if (!parent) break;
      Array.from(parent.children).forEach((child) => {
        if (child === node) return;
        if (shouldSkip(child)) return;
        if (isProtectedDialogNode(child, roots)) return;
        markInert(child);
      });
      node = parent;
    }
  }

  function applyInert() {
    clearInert();
    if (!isAnyOpen()) return;
    const roots = dialogRoots();
    roots.forEach((root) => inertSiblingsAlongPath(root, roots));
  }

  function scheduleInert() {
    if (scheduled) cancelAnimationFrame(scheduled);
    scheduled = requestAnimationFrame(() => {
      scheduled = 0;
      applyInert();
    });
  }

  function closeOthers(except) {
    if (except !== 'menu' && document.body.classList.contains(OVERLAYS.menu)) {
      document.body.classList.remove(OVERLAYS.menu);
    }
    if (except !== 'cart' && document.body.classList.contains(OVERLAYS.cart)) {
      document.body.classList.remove(OVERLAYS.cart);
    }
    if (except !== 'search') {
      document.body.classList.remove(OVERLAYS.search);
      document.documentElement.classList.remove(OVERLAYS.search);
      const panel = document.getElementById('mm-search-panel');
      if (panel && panel.classList.contains('is-open')) {
        document.dispatchEvent(new CustomEvent('mm:search-close-request'));
      }
    }
    if (except !== 'filters') {
      document.dispatchEvent(new CustomEvent('mm:filters-close-request'));
    }
  }

  function containFilterFocus(event) {
    if (!filtersOpen()) return;
    const panel = document.querySelector(
      '.mm-filters.is-panel-open [data-mm-filters-panel], [data-mm-filters].is-panel-open [data-mm-filters-panel]'
    );
    if (!panel) return;
    const target = event.target;
    if (!(target instanceof Node) || panel.contains(target)) return;
    const closeBtn = panel.querySelector('.mm-filters__panel-close');
    const fallback = closeBtn || panel.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (fallback && typeof fallback.focus === 'function') {
      try {
        fallback.focus({ preventScroll: true });
      } catch (_) {
        try {
          fallback.focus();
        } catch (e) {}
      }
    }
  }

  window.mmA11yOverlays = {
    closeOthers,
    syncInert: applyInert,
    clearInert,
  };

  document.addEventListener('mm:overlay-open', (event) => {
    const which = event.detail && event.detail.which;
    if (which) closeOthers(which);
    scheduleInert();
  });

  document.addEventListener('mm:overlay-close', () => {
    scheduleInert();
  });

  document.addEventListener('mm:filters:updated', () => {
    scheduleInert();
  });

  document.addEventListener('focusin', containFilterFocus, true);

  const observer = new MutationObserver(() => {
    scheduleInert();
  });

  function init() {
    // Menu / cart / search toggle body or <html> classes. Filter open state is
    // synced via mm:overlay-open / mm:overlay-close / mm:filters:updated.
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    applyInert();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
