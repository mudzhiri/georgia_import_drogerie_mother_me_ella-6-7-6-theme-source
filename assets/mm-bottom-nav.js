/* MOTHER & ME — MOT-002 bottom-nav active state.
   Observes existing routes and overlay events. Does not open drawers or fetch cart. */
(() => {
  const ITEM_SEL = '.halo-sticky-toolbar-mobile .bottom-bar--list > .list-item[data-mm-toolbar]';
  const KEYS = ['home', 'search', 'categories', 'account', 'wishlist', 'cart'];

  function shopRoot() {
    let root = window.Shopify?.routes?.root || window.routes?.root || '/';
    if (!root.endsWith('/')) root += '/';
    return root;
  }

  function stripRoot(pathname) {
    const path = pathname || '/';
    const root = shopRoot();
    if (root !== '/' && path.indexOf(root.slice(0, -1)) === 0) {
      const rest = path.slice(root.length - 1) || '/';
      return rest.endsWith('/') && rest !== '/' ? rest.slice(0, -1) : rest || '/';
    }
    return path.endsWith('/') && path !== '/' ? path.slice(0, -1) : path;
  }

  function isProductPath(path) {
    return path === '/products' || path.startsWith('/products/') || path.includes('/products/');
  }

  function routeKey() {
    const path = stripRoot(window.location.pathname);
    const pageType = document.body?.className.match(/template-([a-z0-9_/-]+)/)?.[1] || '';

    // Collection-context PDPs use /collections/:handle/products/:handle.
    // Those are product pages, not category pages.
    if (pageType === 'product' || isProductPath(path)) return '';

    if (pageType === 'index' || path === '/') return 'home';
    if (pageType === 'search' || path === '/search' || path.startsWith('/search/')) return 'search';
    if (pageType === 'collection' || pageType === 'list-collections') return 'categories';
    if (path === '/collections' || /^\/collections\/[^/]+$/.test(path)) return 'categories';
    if (pageType === 'cart' || path === '/cart') return 'cart';
    if (pageType.indexOf('customers') === 0 || path === '/account' || path.startsWith('/account/')) {
      return 'account';
    }
    if (path === '/pages/wishlist' || path === '/pages/wish-list' || path.endsWith('/pages/wishlist')) {
      return 'wishlist';
    }
    return '';
  }

  function linkPath(anchor) {
    try {
      const url = new URL(anchor.href, window.location.origin);
      return stripRoot(url.pathname);
    } catch (_) {
      return '';
    }
  }

  function isCurrentPageLink(anchor) {
    if (!anchor || anchor.tagName !== 'A' || !anchor.getAttribute('href')) return false;
    const hrefPath = linkPath(anchor);
    const path = stripRoot(window.location.pathname);
    if (!hrefPath) return false;
    return hrefPath === path;
  }

  function overlayKey() {
    if (document.body.classList.contains('mm-search-open') || document.documentElement.classList.contains('mm-search-open')) {
      return 'search';
    }
    if (document.body.classList.contains('cart-sidebar-show')) return 'cart';
    if (document.body.classList.contains('menu_open')) return 'categories';
    const wishlistDrawer = document.querySelector('#halo-wishlist-sidebar.is-open, .wishlist-sidebar-show, body.wishlist-sidebar-show');
    if (wishlistDrawer) return 'wishlist';
    return '';
  }

  function controls() {
    return [...document.querySelectorAll(ITEM_SEL)];
  }

  function itemKey(el) {
    return el.getAttribute('data-mm-toolbar') || '';
  }

  function setActive(key) {
    controls().forEach((li) => {
      const current = itemKey(li);
      const control = li.querySelector('a, button, .mm-toolbar-search, .mm-toolbar-cart');
      const isActive = Boolean(key) && current === key;
      li.classList.toggle('is-mm-nav-active', isActive);
      if (control) control.classList.toggle('is-mm-nav-active', isActive);

      if (control && control.tagName === 'A') {
        if (isCurrentPageLink(control)) control.setAttribute('aria-current', 'page');
        else control.removeAttribute('aria-current');
      }
    });
  }

  function sync() {
    const overlay = overlayKey();
    setActive(overlay || routeKey());
  }

  function boot() {
    if (!document.querySelector('.halo-sticky-toolbar-mobile')) return;
    sync();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  document.addEventListener('mm:overlay-open', sync);
  document.addEventListener('mm:overlay-close', sync);
  window.addEventListener('popstate', sync);
  window.addEventListener('pageshow', sync);
  document.addEventListener('shopify:section:load', boot);

  const observer = new MutationObserver(sync);
  const startObserve = () => {
    if (!document.body) return;
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  };
  if (document.body) startObserve();
  else document.addEventListener('DOMContentLoaded', startObserve);

  window.mmBottomNav = { sync, routeKey, overlayKey, KEYS };
})();
