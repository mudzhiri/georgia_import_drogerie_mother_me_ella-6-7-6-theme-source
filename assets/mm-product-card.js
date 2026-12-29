/**
 * MOTHER & ME — product cards: ATC, gallery, wishlist sync helpers.
 * Event-delegated; safe after filters / section reloads (no MutationObserver).
 */
(function () {
  'use strict';

  if (window.__mmProductCardsInit) return;
  window.__mmProductCardsInit = true;

  var SUCCESS_MS = 1600;
  var SWIPE_MIN = 40;
  var root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';

  function labelEl(btn) {
    return btn.querySelector('.mm-card-atc__label, .mm-product-card__btn-label') || btn;
  }

  function namedAria(btn, state, visible) {
    var named = btn.getAttribute('data-aria-' + state);
    if (named) return named;
    var title = (btn.getAttribute('data-product-title') || '').trim();
    if (visible && title) return visible + ': ' + title;
    return visible || '';
  }

  function setButtonLabel(btn, visible, state) {
    if (visible != null) labelEl(btn).textContent = visible;
    var aria = namedAria(btn, state, visible);
    if (aria) btn.setAttribute('aria-label', aria);
  }

  function setBusy(btn, busy, text, state) {
    btn.classList.toggle('is-loading', busy);
    btn.disabled = busy;
    btn.setAttribute('aria-busy', busy ? 'true' : 'false');
    if (busy) btn.setAttribute('aria-disabled', 'true');
    else btn.removeAttribute('aria-disabled');
    if (text != null) setButtonLabel(btn, text, state || (busy ? 'adding' : 'add'));
  }

  function showError(scope, message) {
    var err = scope && scope.querySelector('[data-mm-card-error]');
    if (!err) return;
    err.hidden = false;
    err.classList.add('is-visible');
    err.textContent = message;
  }

  function clearError(scope) {
    var err = scope && scope.querySelector('[data-mm-card-error]');
    if (!err) return;
    err.hidden = true;
    err.classList.remove('is-visible');
    err.textContent = '';
  }

  function refreshCartUI() {
    try {
      if (typeof window.Shopify !== 'undefined' && typeof window.Shopify.getCart === 'function') {
        window.Shopify.getCart(function (cart) {
          if (!cart) return;
          var count = cart.item_count;
          document.querySelectorAll('[data-cart-count]').forEach(function (el) {
            el.textContent =
              count >= 100 && window.cartStrings && window.cartStrings.item_99
                ? window.cartStrings.item_99
                : String(count);
            var bubble = el.closest('.cart-count-bubble');
            if (bubble) {
              bubble.classList.toggle('is-empty', !count);
              if (count) bubble.removeAttribute('hidden');
              else bubble.setAttribute('hidden', '');
            }
          });
          if (window.halo && typeof window.halo.updateSidebarCart === 'function') {
            window.halo.updateSidebarCart(cart);
          }
          document.dispatchEvent(new CustomEvent('cart:updated', { detail: { cart: cart } }));
        });
        return;
      }
    } catch (e) { /* fall through */ }

    fetch(root + 'cart.js', { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (cart) {
        document.querySelectorAll('[data-cart-count]').forEach(function (el) {
          el.textContent = String(cart.item_count);
          var bubble = el.closest('.cart-count-bubble');
          if (bubble) {
            bubble.classList.toggle('is-empty', !cart.item_count);
            if (cart.item_count) bubble.removeAttribute('hidden');
            else bubble.setAttribute('hidden', '');
          }
        });
        if (window.halo && typeof window.halo.updateSidebarCart === 'function') {
          window.halo.updateSidebarCart(cart);
        }
        document.dispatchEvent(new CustomEvent('cart:updated', { detail: { cart: cart } }));
      })
      .catch(function () {});
  }

  function addToCart(form, btn) {
    var scope = btn.closest('[data-mm-product-card], .mm-product-card, .mm-collection-card, .mm-card-atc') || form;
    if (btn.disabled || btn.classList.contains('is-loading')) return;

    var addLabel = btn.getAttribute('data-label-add') || labelEl(btn).textContent;
    var addingLabel = btn.getAttribute('data-label-adding') || addLabel;
    var addedLabel = btn.getAttribute('data-label-added') || addLabel;
    var errorLabel = btn.getAttribute('data-label-error') || 'შეცდომა';

    clearError(scope);
    setBusy(btn, true, addingLabel, 'adding');

    var variantId = (form.querySelector('[name="id"]') || {}).value;
    var qty = parseInt((form.querySelector('[name="quantity"]') || {}).value || '1', 10) || 1;
    var guard = window.mmInventory && typeof window.mmInventory.guardAdd === 'function'
      ? window.mmInventory.guardAdd(variantId, qty, { form: form, button: btn })
      : Promise.resolve({ ok: true });

    guard.then(function (gate) {
      if (!gate || gate.ok === false) {
        var blocked = new Error((gate && gate.message) || errorLabel);
        blocked.mmBlocked = true;
        throw blocked;
      }
      return fetch(root + 'cart/add.js', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        body: new FormData(form)
      });
    })
      .then(function (res) {
        return res.json().then(function (data) {
          return { ok: res.ok, data: data };
        });
      })
      .then(function (result) {
        if (!result.ok || result.data.status || result.data.message === 'Cart Error') {
          var apiMsg = result.data && (result.data.description || result.data.message);
          var technical = !apiMsg || /cannot find|invalid|not found|graphql/i.test(String(apiMsg));
          throw new Error(technical ? errorLabel : apiMsg);
        }

        btn.classList.remove('is-loading');
        btn.classList.add('is-success');
        btn.removeAttribute('aria-busy');
        setButtonLabel(btn, addedLabel, 'added');
        btn.disabled = true;
        refreshCartUI();
        if (window.mmFlyToCart && typeof window.mmFlyToCart.play === 'function') {
          window.mmFlyToCart.play({ trigger: btn });
        }

        window.setTimeout(function () {
          btn.classList.remove('is-success');
          setBusy(btn, false, addLabel, 'add');
        }, SUCCESS_MS);
      })
      .catch(function (err) {
        setBusy(btn, false, addLabel, 'add');
        btn.classList.remove('is-success');
        var existing = scope && scope.querySelector('[data-mm-card-error]');
        if (err && err.mmBlocked && existing && !existing.hidden && existing.textContent.trim()) return;
        showError(scope, (err && err.message) || errorLabel);
      });
  }

  function onSubmit(event) {
    var form = event.target.closest('[data-mm-product-form]');
    if (!form) return;
    event.preventDefault();
    event.stopPropagation();
    var btn = form.querySelector('[data-mm-add-to-cart]');
    if (!btn) return;
    addToCart(form, btn);
  }

  /* —— Gallery / Photo Switch —— */
  var SWITCH_MS = 280;
  var fineHover = window.matchMedia('(hover: hover) and (pointer: fine)');
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function parseImages(gallery) {
    try {
      var raw = gallery.getAttribute('data-mm-images');
      var list = JSON.parse(raw || '[]');
      if (!Array.isArray(list)) return [];
      return list.map(function (item) {
        if (!item) return null;
        if (typeof item === 'string') return { src: item, srcset: '', alt: '' };
        if (item.src) return { src: item.src, srcset: item.srcset || '', alt: item.alt || '' };
        return null;
      }).filter(Boolean);
    } catch (e) {
      return [];
    }
  }

  function galleryState(gallery) {
    if (!gallery._mmPhoto) {
      var idx = parseInt(gallery.getAttribute('data-mm-gallery-index') || '0', 10) || 0;
      gallery._mmPhoto = {
        req: 0,
        hover: false,
        fadeTimer: 0,
        displayed: idx,
        target: idx,
        pending: false,
        fadingTo: null,
        fadeIncoming: null,
        fadeOutgoing: null,
        swipeGen: 0,
        swipeTimer: 0,
        manual: gallery.getAttribute('data-mm-gallery-manual') === '1',
      };
    }
    return gallery._mmPhoto;
  }

  function requestedIndex(gallery) {
    var state = galleryState(gallery);
    if (typeof state.target === 'number' && !isNaN(state.target)) return state.target;
    return parseInt(gallery.getAttribute('data-mm-gallery-index') || '0', 10) || 0;
  }

  function clearFading(gallery) {
    galleryLayers(gallery).forEach(function (img) {
      img.classList.remove('is-fading');
    });
  }

  function srcKey(src) {
    return String(src || '').split('?')[0];
  }

  function layerShows(img, item) {
    if (!img || !item || !item.src) return false;
    var src = srcKey(img.getAttribute('src') || img.currentSrc);
    var want = srcKey(item.src);
    return !!(src && want && (src.indexOf(want) !== -1 || want.indexOf(src) !== -1));
  }

  function armSwipeBlock(gallery) {
    var state = galleryState(gallery);
    state.swipeGen += 1;
    var gen = state.swipeGen;
    gallery.setAttribute('data-mm-swipe-block', '1');
    if (state.swipeTimer) window.clearTimeout(state.swipeTimer);
    state.swipeTimer = window.setTimeout(function () {
      var current = galleryState(gallery);
      if (current.swipeGen !== gen) return;
      gallery.removeAttribute('data-mm-swipe-block');
      current.swipeTimer = 0;
    }, 500);
  }

  function restoreCommitted(gallery, images) {
    var state = galleryState(gallery);
    var layers = ensureLayers(gallery);
    if (!layers || !images || !images[state.displayed]) return;
    clearFading(gallery);
    var item = images[state.displayed];
    var keep = null;
    galleryLayers(gallery).forEach(function (img) {
      if (!keep && layerShows(img, item)) keep = img;
    });
    if (!keep) {
      keep = layers.base;
      applyImage(keep, item, layers.base);
    }
    galleryLayers(gallery).forEach(function (img) {
      setLayerA11y(img, img === keep, img === keep ? item.alt : '');
    });
    syncChrome(gallery, state.displayed, images, false);
    state.pending = false;
    state.target = state.displayed;
    state.fadingTo = null;
    state.fadeIncoming = null;
    state.fadeOutgoing = null;
  }

  function settleInterrupted(gallery, images) {
    var state = galleryState(gallery);
    if (state.fadeTimer) {
      window.clearTimeout(state.fadeTimer);
      state.fadeTimer = 0;
    }
    if (state.fadingTo != null && images && images[state.fadingTo] && state.fadeIncoming && state.fadeOutgoing) {
      finishSwap(gallery, state.fadeIncoming, state.fadeOutgoing, images[state.fadingTo], state.fadingTo, images, false);
      return;
    }
    restoreCommitted(gallery, images);
  }

  function galleryLayers(gallery) {
    return gallery.querySelectorAll('img.mm-card-media__layer');
  }

  function galleryBaseEl(gallery) {
    return (
      gallery.querySelector('img.mm-card-media__layer:not(.mm-card-media__layer--swap)') ||
      gallery.querySelector('.mm-card-media__image:not(.mm-card-media__layer--swap)') ||
      gallery.querySelector('.mm-product-card__image:not(.mm-card-media__layer--swap)') ||
      gallery.querySelector('img:not(.mm-card-media__layer--swap)')
    );
  }

  function galleryImageEl(gallery) {
    return (
      gallery.querySelector('img.mm-card-media__layer.is-active') ||
      galleryBaseEl(gallery) ||
      gallery.querySelector('img')
    );
  }

  function ensureDots(gallery, count) {
    var dots = gallery.querySelector('[data-mm-gallery-dots]');
    if (!dots) return;
    if (dots.childElementCount === count) return;
    dots.innerHTML = '';
    for (var i = 0; i < count; i++) {
      var d = document.createElement('span');
      d.className = 'mm-card-media__dot' + (i === 0 ? ' is-active' : '');
      dots.appendChild(d);
    }
  }

  function syncChrome(gallery, idx, images, announce) {
    gallery.setAttribute('data-mm-gallery-index', String(idx));
    ensureDots(gallery, images.length);
    var dots = gallery.querySelectorAll('[data-mm-gallery-dots] .mm-card-media__dot');
    dots.forEach(function (dot, i) {
      dot.classList.toggle('is-active', i === idx);
    });
    if (!announce) return;
    var status = gallery.querySelector('[data-mm-gallery-status]');
    if (status) status.textContent = (idx + 1) + ' / ' + images.length;
  }

  function applyImage(img, item, template) {
    if (!img || !item) return;
    img.setAttribute('src', item.src);
    if (item.srcset) img.setAttribute('srcset', item.srcset);
    else img.removeAttribute('srcset');
    if (template && template.getAttribute('sizes')) {
      img.setAttribute('sizes', template.getAttribute('sizes'));
    }
    img.removeAttribute('data-src');
    img.removeAttribute('data-srcset');
    img.classList.remove('lazyload', 'lazyloading');
    img.classList.add('lazyloaded');
    if (item.alt) img.setAttribute('alt', item.alt);
  }

  function setLayerA11y(img, active, alt) {
    if (!img) return;
    if (active) {
      img.classList.add('is-active');
      img.removeAttribute('aria-hidden');
      if (alt) img.setAttribute('alt', alt);
    } else {
      img.classList.remove('is-active');
      img.setAttribute('aria-hidden', 'true');
      img.setAttribute('alt', '');
    }
  }

  function ensureLayers(gallery) {
    var base = galleryBaseEl(gallery);
    if (!base) return null;
    if (!base.classList.contains('mm-card-media__layer')) {
      base.classList.add('mm-card-media__image', 'mm-card-media__layer', 'is-active');
    }
    var swap = gallery.querySelector('img.mm-card-media__layer--swap');
    if (!swap) {
      swap = document.createElement('img');
      swap.className = 'mm-card-media__image mm-product-card__image mm-card-media__layer mm-card-media__layer--swap';
      swap.setAttribute('alt', '');
      swap.setAttribute('aria-hidden', 'true');
      swap.setAttribute('decoding', 'async');
      swap.setAttribute('loading', 'lazy');
      swap.setAttribute('draggable', 'false');
      if (base.getAttribute('width')) swap.setAttribute('width', base.getAttribute('width'));
      if (base.getAttribute('height')) swap.setAttribute('height', base.getAttribute('height'));
      if (base.parentNode) base.parentNode.insertBefore(swap, base.nextSibling);
    }
    return { base: base, swap: swap, active: galleryImageEl(gallery) };
  }

  function loadGalleryImage(item, template) {
    return new Promise(function (resolve, reject) {
      if (!item || !item.src) {
        reject(new Error('missing'));
        return;
      }
      var probe = new Image();
      if (item.srcset) probe.srcset = item.srcset;
      if (template && template.getAttribute('sizes')) probe.sizes = template.getAttribute('sizes');
      probe.onload = function () {
        if (typeof probe.decode === 'function') {
          probe.decode().then(function () { resolve(item); }).catch(function () { resolve(item); });
        } else {
          resolve(item);
        }
      };
      probe.onerror = function () { reject(new Error('load')); };
      probe.src = item.src;
    });
  }

  function finishSwap(gallery, incoming, outgoing, item, idx, images, announce) {
    var state = galleryState(gallery);
    incoming.classList.remove('is-fading');
    outgoing.classList.remove('is-fading');
    setLayerA11y(incoming, true, item.alt);
    setLayerA11y(outgoing, false, '');
    state.displayed = idx;
    state.target = idx;
    state.pending = false;
    state.fadeTimer = 0;
    state.fadingTo = null;
    state.fadeIncoming = null;
    state.fadeOutgoing = null;
    syncChrome(gallery, idx, images, announce);
    restoreCommitted(gallery, images);
  }

  function setGalleryIndex(gallery, nextIndex, opts) {
    opts = opts || {};
    var images = parseImages(gallery);
    if (images.length < 2) return;
    var idx = ((nextIndex % images.length) + images.length) % images.length;
    var state = galleryState(gallery);
    var layers = ensureLayers(gallery);
    if (!layers) return;

    if (opts.manual) {
      state.manual = true;
      gallery.setAttribute('data-mm-gallery-manual', '1');
    }

    /* Every valid selection invalidates older loads, even when returning
       to the already visible image or finishing through an early return. */
    var req = ++state.req;

    settleInterrupted(gallery, images);
    layers = ensureLayers(gallery);
    if (!layers) return;
    state.target = idx;

    if (idx === state.displayed && !opts.force && !state.pending) {
      restoreCommitted(gallery, images);
      syncChrome(gallery, idx, images, !!opts.manual);
      return;
    }
    if (idx === state.displayed && opts.force && !state.pending) {
      var showing = galleryImageEl(gallery);
      if (showing && layerShows(showing, images[idx])) {
        restoreCommitted(gallery, images);
        syncChrome(gallery, idx, images, !!opts.manual);
        return;
      }
    }

    state.pending = true;
    var item = images[idx];
    var template = layers.active || layers.base;

    loadGalleryImage(item, template).then(function () {
      if (req !== state.req) return;
      layers = ensureLayers(gallery);
      if (!layers) return;
      var outgoing = layers.active || layers.base;
      var incoming = outgoing === layers.swap ? layers.base : layers.swap;
      if (galleryLayers(gallery).length > 2) return;

      applyImage(incoming, item, template);
      incoming.classList.add('is-fading');
      outgoing.classList.add('is-fading');
      incoming.setAttribute('aria-hidden', 'true');
      incoming.setAttribute('alt', '');
      state.fadingTo = idx;
      state.fadeIncoming = incoming;
      state.fadeOutgoing = outgoing;
      syncChrome(gallery, idx, images, !!opts.manual);

      var instant = !!(opts.instant || reduceMotion.matches);
      if (instant) {
        incoming.classList.add('is-active');
        outgoing.classList.remove('is-active');
        finishSwap(gallery, incoming, outgoing, item, idx, images, false);
      } else {
        incoming.classList.remove('is-active');
        void incoming.offsetWidth;
        incoming.classList.add('is-active');
        outgoing.classList.remove('is-active');
        if (state.fadeTimer) window.clearTimeout(state.fadeTimer);
        state.fadeTimer = window.setTimeout(function () {
          if (req !== state.req) return;
          finishSwap(gallery, incoming, outgoing, item, idx, images, false);
        }, SWITCH_MS);
      }
    }).catch(function () {
      if (req !== state.req) return;
      restoreCommitted(gallery, images);
    });
  }

  function canHoverSwitch(gallery) {
    var state = galleryState(gallery);
    return fineHover.matches && !state.manual && gallery.getAttribute('data-mm-gallery-manual') !== '1';
  }

  function onGalleryPointerOver(event) {
    var gallery = event.target.closest('[data-mm-card-gallery]');
    if (!gallery || !canHoverSwitch(gallery)) return;
    if (event.relatedTarget && gallery.contains(event.relatedTarget)) return;
    galleryState(gallery).hover = true;
    setGalleryIndex(gallery, 1, { hover: true });
  }

  function onGalleryPointerOut(event) {
    var gallery = event.target.closest('[data-mm-card-gallery]');
    if (!gallery) return;
    if (event.relatedTarget && gallery.contains(event.relatedTarget)) return;
    var state = galleryState(gallery);
    if (!state.hover) return;
    state.hover = false;
    if (state.manual || gallery.getAttribute('data-mm-gallery-manual') === '1') return;
    state.req += 1;
    state.pending = false;
    settleInterrupted(gallery, parseImages(gallery));
    setGalleryIndex(gallery, 0, { hover: true, force: true });
  }

  function onGalleryClick(event) {
    var prev = event.target.closest('[data-mm-gallery-prev]');
    var next = event.target.closest('[data-mm-gallery-next]');
    if (!prev && !next) return;
    var gallery = event.target.closest('[data-mm-card-gallery]');
    if (!gallery) return;
    event.preventDefault();
    event.stopPropagation();
    var cur = requestedIndex(gallery);
    setGalleryIndex(gallery, prev ? cur - 1 : cur + 1, { manual: true });
  }

  function onMediaLinkClick(event) {
    var gallery = event.target.closest('[data-mm-card-gallery]');
    if (!gallery || gallery.getAttribute('data-mm-swipe-block') !== '1') return;
    if (event.target.closest('a.card-link, a.mm-card-media__link, a.mm-product-card__media')) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /* Touch swipe */
  var swipe = { gallery: null, x: 0, y: 0, active: false, locked: null };

  function onTouchStart(event) {
    var gallery = event.target.closest('[data-mm-card-gallery]');
    if (!gallery || !event.touches || event.touches.length !== 1) return;
    if (event.target.closest('.mm-card-wishlist, .mm-card-share, .mm-card-media__nav, .mm-card-atc')) return;
    swipe.gallery = gallery;
    swipe.x = event.touches[0].clientX;
    swipe.y = event.touches[0].clientY;
    swipe.active = true;
    swipe.locked = null;
  }

  function onTouchMove(event) {
    if (!swipe.active || !swipe.gallery || !event.touches || event.touches.length !== 1) return;
    var dx = event.touches[0].clientX - swipe.x;
    var dy = event.touches[0].clientY - swipe.y;
    if (swipe.locked == null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
      swipe.locked = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    }
    if (swipe.locked === 'h' && event.cancelable) {
      event.preventDefault();
    }
  }

  function onTouchEnd(event) {
    if (!swipe.active || !swipe.gallery) {
      swipe.active = false;
      return;
    }
    var touch = event.changedTouches && event.changedTouches[0];
    var dx = touch ? touch.clientX - swipe.x : 0;
    var gallery = swipe.gallery;
    var wasH = swipe.locked === 'h';
    swipe.active = false;
    swipe.gallery = null;
    swipe.locked = null;
    if (!wasH || Math.abs(dx) < SWIPE_MIN) return;
    armSwipeBlock(gallery);
    var cur = requestedIndex(gallery);
    setGalleryIndex(gallery, dx < 0 ? cur + 1 : cur - 1, { blockClick: true, manual: true });
  }

  function onTouchCancel() {
    swipe.active = false;
    swipe.gallery = null;
    swipe.locked = null;
  }

  /* Wishlist/share: owned by mm-wishlist.js / mm-share.js (avoid double listeners). */

  function refreshAfterDomChange() {
    document.querySelectorAll('[data-mm-card-gallery]').forEach(function (gallery) {
      var images = parseImages(gallery);
      if (images.length > 1) ensureDots(gallery, images.length);
    });
    if (window.mmWishlist && typeof window.mmWishlist.sync === 'function') {
      window.mmWishlist.sync();
    }
  }

  function onImageError(event) {
    var img = event.target;
    if (!img || img.tagName !== 'IMG') return;
    if (!img.classList.contains('mm-product-card__image') && !img.closest('[data-mm-card-gallery]')) return;
    img.setAttribute('data-mm-broken', '1');
  }

  function init() {
    document.addEventListener('submit', onSubmit, true);
    document.addEventListener('click', onGalleryClick, true);
    document.addEventListener('click', onMediaLinkClick, true);
    document.addEventListener('mouseover', onGalleryPointerOver, true);
    document.addEventListener('mouseout', onGalleryPointerOut, true);
    document.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
    document.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
    document.addEventListener('touchcancel', onTouchCancel, { passive: true, capture: true });
    document.addEventListener('error', onImageError, true);
    document.addEventListener('shopify:section:load', refreshAfterDomChange);
    document.addEventListener('mm:collection:updated', refreshAfterDomChange);
    document.addEventListener('mm:filters:updated', refreshAfterDomChange);
    refreshAfterDomChange();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
