/**
 * MOTHER & ME — MOT-007 fly-to-cart.
 * Visual only. Starts solely from confirmed add-to-cart success hooks.
 * Does not touch cart counts, requests, or drawer flow.
 */
(function () {
  'use strict';

  var DURATION_MS = 500;
  var END_SCALE = 0.2;
  var MAX_FLIGHTS = 3;
  var SCROLL_TOLERANCE = 120;
  var PULSE_MS = 180;
  var OFFSCREEN_SIZE = 96;
  var flights = [];
  var layer = null;

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // Drawer, popups ("…-show"), mobile menu, search and quick shop all flag the body.
  var OVERLAY_CLASS = /(^|\s)([\w-]+-show|menu_open|mm-search-open|open_search_mobile|open_search_menu|sticky-search-open|quick_shop_popup_mobile|show-mobile-options)(\s|$)/;

  function overlayOpen() {
    return !!document.body && OVERLAY_CLASS.test(document.body.className);
  }

  function ancestorHidden(el) {
    var node = el;
    while (node && node.nodeType === 1) {
      var style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return true;
      node = node.parentElement;
    }
    return false;
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    if (ancestorHidden(el)) return false;
    var style = window.getComputedStyle(el);
    if (Number(style.opacity) === 0) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    if (rect.bottom <= 0 || rect.right <= 0) return false;
    if (rect.top >= window.innerHeight || rect.left >= window.innerWidth) return false;
    return true;
  }

  function pickVisible(nodes) {
    for (var i = 0; i < nodes.length; i += 1) {
      if (isVisible(nodes[i])) return nodes[i];
    }
    return null;
  }

  function findCartTarget() {
    var mobile = window.matchMedia && window.matchMedia('(max-width: 1024px)').matches;
    var toolbar = pickVisible(document.querySelectorAll('.mm-toolbar-cart'));
    if (mobile && toolbar) return toolbar;
    var header = pickVisible(
      document.querySelectorAll('.header__icon--cart, a.cart-icon-bubble, #cart-icon-bubble')
    );
    if (header) return header;
    return toolbar;
  }

  function usableImage(img) {
    if (!img || img.tagName !== 'IMG') return false;
    if (!img.currentSrc && !img.getAttribute('src')) return false;
    if (!img.complete || !img.naturalWidth) return false;
    var rect = img.getBoundingClientRect();
    return rect.width >= 8 && rect.height >= 8;
  }

  function firstUsable(nodes) {
    var fallback = null;
    for (var i = 0; i < nodes.length; i += 1) {
      if (!usableImage(nodes[i])) continue;
      if (isVisible(nodes[i])) return nodes[i];
      if (!fallback) fallback = nodes[i];
    }
    return fallback;
  }

  function findSourceImage(trigger) {
    if (!trigger) return null;
    var card = trigger.closest(
      '[data-mm-product-card], .mm-product-card, .mm-collection-card, .product-item, article'
    );
    if (card) {
      var cardImg = firstUsable([
        card.querySelector('img.mm-card-media__layer.is-active'),
        card.querySelector('.mm-card-media img.mm-card-media__image'),
        card.querySelector('.mm-card-media img'),
        card.querySelector('.card-media img'),
        card.querySelector('img')
      ]);
      if (cardImg) return cardImg;
    }

    var pdp = firstUsable([
      document.querySelector('.mm-product-gallery .productView-image.slick-active img'),
      document.querySelector('.mm-product-gallery .slick-current img'),
      document.querySelector('.mm-product-gallery .productView-img-container img'),
      document.querySelector('.mm-product-gallery img'),
      document.querySelector('.productView-image img')
    ]);
    if (pdp) return pdp;

    var nearby = trigger.closest('form, .productView, .productView-stickyCart, [data-mm-sticky-buybar], [data-sticky-add-to-cart]');
    if (nearby) {
      var nearImg = nearby.querySelector('img');
      if (usableImage(nearImg)) return nearImg;
    }
    return null;
  }

  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    layer = document.createElement('div');
    layer.className = 'mm-fly-to-cart-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.setAttribute('data-mm-fly-layer', '');
    document.body.appendChild(layer);
    return layer;
  }

  function clearFlight(flight) {
    if (!flight) return;
    window.clearTimeout(flight.timer);
    if (flight.anim && typeof flight.anim.cancel === 'function') {
      try { flight.anim.cancel(); } catch (e) {}
    }
    if (flight.node && flight.node.parentNode) flight.node.parentNode.removeChild(flight.node);
    flights = flights.filter(function (item) { return item !== flight; });
    if (layer && !flights.length && layer.parentNode) {
      layer.parentNode.removeChild(layer);
      layer = null;
    }
  }

  function clearAll() {
    flights.slice().forEach(clearFlight);
    document.querySelectorAll('.mm-fly-to-cart-flyer, [data-mm-fly-layer]').forEach(function (node) {
      if (node.parentNode) node.parentNode.removeChild(node);
    });
    layer = null;
  }

  // Web Animations: the pinned desktop header sets "animation: none !important" on its icons.
  function pulseTarget(target) {
    if (!target || reducedMotion() || typeof target.animate !== 'function') return;
    target.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.08)', offset: 0.45 }, { transform: 'scale(1)' }],
      { duration: PULSE_MS, easing: 'ease-out' }
    );
  }

  // Sticky buy bar: the product image is scrolled away, so start small at the pressed button.
  function startRect(source, trigger) {
    if (isVisible(source)) return source.getBoundingClientRect();
    var origin = pickVisible([document.querySelector('[data-mm-sticky-atc]'), trigger]);
    if (!origin) return null;
    var box = origin.getBoundingClientRect();
    var img = source.getBoundingClientRect();
    var ratio = OFFSCREEN_SIZE / Math.max(img.width, img.height);
    var width = img.width * ratio;
    var height = img.height * ratio;
    return {
      left: box.left + (box.width - width) / 2,
      top: box.top + (box.height - height) / 2,
      width: width,
      height: height
    };
  }

  function curvePoint(t, start, control, end) {
    var u = 1 - t;
    return {
      x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
      y: u * u * start.y + 2 * u * t * control.y + t * t * end.y
    };
  }

  function play(options) {
    options = options || {};
    if (reducedMotion() || overlayOpen()) return false;
    if (flights.length >= MAX_FLIGHTS) return false;

    var trigger = options.trigger || options.source || null;
    var source = options.image || findSourceImage(trigger);
    if (!usableImage(source)) return false;

    var target = findCartTarget();
    if (!target) return false;

    var from = startRect(source, trigger);
    if (!from) return false;
    var to = target.getBoundingClientRect();
    var start = { x: from.left, y: from.top };
    var end = {
      x: to.left + to.width / 2 - (from.width * END_SCALE) / 2,
      y: to.top + to.height / 2 - (from.height * END_SCALE) / 2
    };
    var control = {
      x: (start.x + end.x) / 2,
      y: Math.max(8, Math.min(start.y, end.y) - Math.max(48, Math.abs(end.x - start.x) * 0.18))
    };

    var flyer = document.createElement('img');
    flyer.className = 'mm-fly-to-cart-flyer';
    flyer.src = source.currentSrc || source.src;
    flyer.alt = '';
    flyer.setAttribute('aria-hidden', 'true');
    flyer.setAttribute('draggable', 'false');
    flyer.width = Math.round(from.width);
    flyer.height = Math.round(from.height);
    flyer.style.width = Math.round(from.width) + 'px';
    flyer.style.height = Math.round(from.height) + 'px';
    flyer.dataset.mmFlyTarget = target.classList.contains('mm-toolbar-cart') ? 'toolbar' : 'header';
    ensureLayer().appendChild(flyer);

    var frames = [];
    var steps = 12;
    for (var i = 0; i <= steps; i += 1) {
      var t = i / steps;
      var p = curvePoint(t, start, control, end);
      var scale = 1 - (1 - END_SCALE) * t;
      var opacity = t < 0.82 ? 1 : Math.max(0, 1 - (t - 0.82) / 0.18);
      frames.push({
        transform: 'translate3d(' + p.x + 'px,' + p.y + 'px,0) scale(' + scale + ')',
        opacity: opacity,
        offset: t
      });
    }

    var flight = { node: flyer, anim: null, target: target, scrollY: window.pageYOffset };
    flights.push(flight);

    var finished = false;
    function done() {
      if (finished || flights.indexOf(flight) === -1) return;
      finished = true;
      if (!overlayOpen()) pulseTarget(target);
      clearFlight(flight);
    }

    if (typeof flyer.animate === 'function') {
      flight.anim = flyer.animate(frames, {
        duration: DURATION_MS,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards'
      });
      flight.anim.onfinish = done;
      flight.anim.oncancel = function () { clearFlight(flight); };
    } else {
      flyer.style.transform = frames[frames.length - 1].transform;
      window.setTimeout(done, DURATION_MS);
    }

    flight.timer = window.setTimeout(done, DURATION_MS + 80);
    return true;
  }

  window.addEventListener('pagehide', clearAll);
  window.addEventListener('resize', clearAll);
  window.addEventListener('orientationchange', clearAll);
  window.addEventListener('scroll', function () {
    // Ignore layout shifts and small scrolls; the cart target stays fixed on screen.
    flights.slice().forEach(function (flight) {
      if (Math.abs(window.pageYOffset - flight.scrollY) > SCROLL_TOLERANCE) clearFlight(flight);
    });
  }, { passive: true });
  document.addEventListener('shopify:section:load', clearAll);
  document.addEventListener('shopify:section:unload', clearAll);

  window.mmFlyToCart = {
    play: play,
    clear: clearAll,
    findTarget: findCartTarget,
    findSource: findSourceImage,
    activeCount: function () { return flights.length; }
  };
})();
