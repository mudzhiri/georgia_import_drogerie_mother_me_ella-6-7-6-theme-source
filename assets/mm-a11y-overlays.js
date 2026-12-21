/**
 * MOTHER & ME — exclusive overlays + background inert while a modal is open.
 * Coordinates menu / search / cart / filters without replacing their own logic.
 *
 * MM-016: filter panel lives inside MainContent with the product grid. Body-child
 * inert alone is not enough — siblings along the dialog→body path must be inerted.
 * Do not inert ancestors of the open dialog.
 */
(function () {
  'use strict';

  const OVERLAYS = {
    menu: 'menu_open',
    cart: 'cart-sidebar-show',
    search: 'mm-search-open',
    filters: 'mm-filters-open',
  };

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
      const panel =
        document.querySelector('.mm-filters.is-panel-open [data-mm-filters-panel]') ||
        document.querySelector('[data-mm-filters].is-panel-open [data-mm-filters-panel]');
      if (panel) roots.push(panel);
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

  function markInert(el) {
    if (!el || inertNodes.indexOf(el) !== -1) return;
    try {
      el.inert = true;
    } catch (_) {
      el.setAttribute('inert', '');
    }
    if (!el.hasAttribute('aria-hidden')) {
      el.setAttribute('aria-hidden', 'true');
      el.dataset.mmA11yAriaHidden = '1';
    }
    inertNodes.push(el);
  }

  function clearInert() {
    inertNodes.forEach((el) => {
      try {
        el.inert = false;
      } catch (_) {
        el.removeAttribute('inert');
      }
      if (el.getAttribute('aria-hidden') === 'true' && el.dataset.mmA11yAriaHidden === '1') {
        el.removeAttribute('aria-hidden');
        delete el.dataset.mmA11yAriaHidden;
      }
    });
    inertNodes = [];
  }

  /**
   * Inert every sibling of the dialog and of each ancestor up to <body>.
   * Ancestors themselves stay interactive so the open dialog remains reachable.
   */
  function inertSiblingsAlongPath(dialog) {
    let node = dialog;
    while (node && node !== document.body) {
      const parent = node.parentElement;
      if (!parent) break;
      Array.from(parent.children).forEach((child) => {
        if (child === node) return;
        if (shouldSkip(child)) return;
        markInert(child);
      });
      node = parent;
    }
  }

  function applyInert() {
    clearInert();
    if (!isAnyOpen()) return;
    dialogRoots().forEach((root) => inertSiblingsAlongPath(root));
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
