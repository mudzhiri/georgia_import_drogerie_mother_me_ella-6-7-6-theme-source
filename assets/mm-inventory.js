/**
 * MOTHER & ME — MM-015 cumulative inventory.
 * Remaining = tracked deny-policy stock minus quantity of that variant already in cart.
 * Browser guard + Shopify cart.js verification (Ajax /cart/add.js can oversell).
 */
(function () {
  'use strict';

  if (window.__mmInventoryInit) return;
  window.__mmInventoryInit = true;

  var root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
  var cartCache = null;
  var cartCacheAt = 0;
  var inflightByVariant = {};
  var firstCart = {
    gen: 0,
    phase: 'idle',
    inflight: false,
    waiters: [],
    rateLimitUntil: 0,
    beforeCart: null
  };
  var FIRST_CART_RECONCILE_MS = 8000;
  var FIRST_CART_UI_MS = 20000;
  var FIRST_CART_GET_MS = 4000;
  var RATE_LIMIT_FALLBACK_MS = 4000;
  var RATE_LIMIT_MAX_MS = 60000;
  var origFetch = window.fetch.bind(window);
  var patchedShopify = false;
  var patchedJquery = false;

  function strings() {
    return window.mmAtcErrorStrings || {};
  }

  function msgAlready() {
    return (
      strings().alreadyInCart ||
      'ამ პროდუქტის ხელმისაწვდომი რაოდენობა უკვე კალათაშია.'
    );
  }

  function msgFirstCartUnknown() {
    return (
      strings().firstCartUnknown ||
      'კალათაში დამატების შედეგი უცნობია. გთხოვთ, შეამოწმოთ კალათა. სანამ კალათა არ დადასტურდება, ახალი დამატება არ მოხდება.'
    );
  }

  function msgFirstCartPartial() {
    return (
      strings().firstCartPartial ||
      'კალათაში შესაძლოა მხოლოდ ნაწილი დაემატა. გთხოვთ, შეამოწმოთ კალათა.'
    );
  }

  function msgFirstCartRateLimited() {
    return (
      strings().firstCartRateLimited ||
      'მოთხოვნები დროებით შეიზღუდა. გთხოვთ, მოიცადოთ და შემდეგ სცადოთ თავიდან.'
    );
  }

  function msgMax(max) {
    var template =
      (window.mmProductQuantityI18n && window.mmProductQuantityI18n.max) ||
      'მარაგში ხელმისაწვდომია მხოლოდ {{ max }} ერთეული.';
    return String(template).replace(/\{\{\s*max\s*\}\}/g, String(max));
  }

  function parseId(value) {
    var n = parseInt(value, 10);
    return Number.isFinite(n) ? n : NaN;
  }

  function cartQtyForVariant(cart, variantId) {
    var id = String(variantId);
    var total = 0;
    if (!cart || !Array.isArray(cart.items)) return 0;
    cart.items.forEach(function (item) {
      if (String(item.variant_id || item.id) === id) {
        total += Number(item.quantity) || 0;
      }
    });
    return total;
  }

  function readSellingPolicy(productId, variantId) {
    var maps = [
      window['cart_selling_array_' + productId],
      window['selling_array_' + productId],
      window['quick_shop_policy_array_' + productId],
      window['quick_view_selling_array_' + productId]
    ];
    for (var i = 0; i < maps.length; i++) {
      var map = maps[i];
      if (map && map[variantId] != null) return String(map[variantId]);
    }
    return '';
  }

  function readInvenQty(productId, variantId) {
    var maps = [
      window['product_inven_array_' + productId],
      window['quick_shop_inven_array_' + productId],
      window['quick_view_inven_array_' + productId]
    ];
    for (var i = 0; i < maps.length; i++) {
      var map = maps[i];
      if (map && map[variantId] != null) {
        var n = parseInt(map[variantId], 10);
        if (Number.isFinite(n)) return n;
      }
    }
    return NaN;
  }

  function findFormForVariant(variantId) {
    if (!variantId) return null;
    var form =
      document.querySelector('[data-mm-product-form][data-mm-variant-id="' + variantId + '"]') ||
      null;
    if (form) return form;
    var idInput = document.querySelector(
      'form[data-mm-product-form] input[name="id"][value="' + variantId + '"], form[action*="/cart/add"] input[name="id"][value="' + variantId + '"]'
    );
    return idInput ? idInput.closest('form') : null;
  }

  /**
   * @returns {{ tracked: boolean, policy: string, available: number } | null}
   */
  function resolveLimit(variantId, hint) {
    hint = hint || {};
    var form = hint.form || findFormForVariant(variantId);
    var button = hint.button || null;
    if (!button && form) button = form.querySelector('[data-mm-add-to-cart], [data-btn-addtocart], [name="add"]');
    var productId =
      hint.productId ||
      (form && form.getAttribute('data-product-id')) ||
      (button && button.dataset && button.dataset.product) ||
      '';

    var policy =
      hint.policy ||
      (form && form.getAttribute('data-mm-inventory-policy')) ||
      (button && button.getAttribute('data-mm-inventory-policy')) ||
      readSellingPolicy(productId, variantId) ||
      '';

    var management =
      hint.management ||
      (form && form.getAttribute('data-mm-inventory-management')) ||
      '';

    var available = NaN;
    if (hint.available != null && hint.available !== '') available = parseInt(hint.available, 10);
    if (!Number.isFinite(available) && form) {
      available = parseInt(form.getAttribute('data-mm-inventory-quantity'), 10);
    }
    if (!Number.isFinite(available) && button) {
      available = parseInt(button.getAttribute('data-inventory-quantity') || button.getAttribute('data-mm-inventory-quantity'), 10);
    }
    if (!Number.isFinite(available)) {
      var qtyInput =
        (form && form.querySelector('[name="quantity"][data-inventory-quantity], .quantity__input[data-inventory-quantity]')) ||
        document.querySelector('.quantity__input[data-inventory-quantity][data-product="' + productId + '"]') ||
        document.querySelector('.productView .quantity__input[data-inventory-quantity]');
      if (qtyInput) available = parseInt(qtyInput.getAttribute('data-inventory-quantity'), 10);
    }
    if (!Number.isFinite(available)) available = readInvenQty(productId, variantId);

    var tracked = management === 'shopify' || Number.isFinite(available);
    if (policy === 'continue') {
      return { tracked: tracked, policy: 'continue', available: available };
    }
    // Deny (or unknown policy with a known stock figure): enforce displayed stock.
    if (Number.isFinite(available) && available >= 0 && policy !== 'continue') {
      return { tracked: true, policy: policy || 'deny', available: available };
    }
    return { tracked: false, policy: policy || '', available: NaN };
  }

  function limitApplies(limit) {
    return !!(limit && limit.tracked && limit.policy !== 'continue' && Number.isFinite(limit.available) && limit.available >= 0);
  }

  function fetchCart(force) {
    var now = Date.now();
    if (!force && cartCache && now - cartCacheAt < 800) {
      return Promise.resolve(cartCache);
    }
    return origFetch(root + 'cart.js', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('cart.js ' + r.status);
        return r.json();
      })
      .then(function (cart) {
        cartCache = cart;
        cartCacheAt = Date.now();
        return cart;
      });
  }

  function invalidateCart() {
    cartCache = null;
    cartCacheAt = 0;
  }

  function evaluate(variantId, requestedQty, cart, hint) {
    var limit = resolveLimit(variantId, hint);
    var inCart = cartQtyForVariant(cart, variantId);
    var requested = parseInt(requestedQty, 10);
    if (!Number.isFinite(requested) || requested < 1) requested = 1;

    if (!limitApplies(limit)) {
      return { ok: true, remaining: Infinity, inCart: inCart, requested: requested, limit: limit };
    }

    var remaining = Math.max(0, limit.available - inCart);
    if (requested > remaining) {
      var message = remaining <= 0 ? msgAlready() : msgMax(limit.available);
      return {
        ok: false,
        remaining: remaining,
        inCart: inCart,
        requested: requested,
        available: limit.available,
        message: message,
        limit: limit
      };
    }
    return {
      ok: true,
      remaining: remaining,
      inCart: inCart,
      requested: requested,
      available: limit.available,
      limit: limit
    };
  }

  function withVariantLock(variantId, fn) {
    var key = String(variantId);
    var prev = inflightByVariant[key] || Promise.resolve();
    var next = prev.then(fn, fn);
    inflightByVariant[key] = next.then(
      function () {},
      function () {}
    );
    return next;
  }

  function addSucceeded(result) {
    if (!result) return false;
    if (typeof result.ok === 'boolean') return result.ok;
    if (result.xhr && typeof result.xhr.status === 'number') {
      return result.xhr.status >= 200 && result.xhr.status < 300 && !(result.data && result.data.status);
    }
    return !!(result.data && !result.data.status);
  }

  function firstCartUnknownError() {
    var err = new Error(msgFirstCartUnknown());
    err.mmFirstCart = true;
    return err;
  }

  function firstCartRateLimitError() {
    var err = new Error(msgFirstCartRateLimited());
    err.mmFirstCart = true;
    err.mmRateLimited = true;
    return err;
  }

  function httpStatusOf(value) {
    if (!value) return 0;
    if (value.xhr && typeof value.xhr.status === 'number') return value.xhr.status;
    if (typeof value.status === 'number') return value.status;
    return 0;
  }

  function shopifyErrorBody(value) {
    if (!value) return null;
    var xhr = value.xhr || value;
    var body = xhr.responseJSON || value.data || null;
    if (!body && xhr.responseText) {
      try {
        body = JSON.parse(xhr.responseText);
      } catch (e) {
        body = null;
      }
    }
    return body && typeof body === 'object' ? body : null;
  }

  function retryAfterMs(header) {
    if (header == null || header === '') return RATE_LIMIT_FALLBACK_MS;
    var seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(RATE_LIMIT_MAX_MS, Math.max(0, seconds * 1000));
    }
    var when = Date.parse(header);
    if (Number.isFinite(when)) {
      return Math.min(RATE_LIMIT_MAX_MS, Math.max(0, when - Date.now()));
    }
    return RATE_LIMIT_FALLBACK_MS;
  }

  function cartFingerprint(cart) {
    if (!cart || !Array.isArray(cart.items)) return '0';
    return cart.items
      .map(function (item) {
        return String(item.variant_id || item.id) + 'x' + String(Number(item.quantity) || 0);
      })
      .sort()
      .join('|') + '#' + String(Number(cart.item_count) || 0);
  }

  function hadEstablishedCart(cart) {
    return !!(cart && Number(cart.item_count) > 0);
  }

  /**
   * Shared Fetch/jQuery classification. HTTP status or Shopify error text alone
   * never proves that the cart was left unchanged.
   */
  function classifyAddOutcome(info) {
    var status = Number(info && info.status) || 0;
    if (status === 429) return 'RATE_LIMITED';
    if (info && !info.rejected && status >= 200 && status < 300 && addSucceeded(info.result)) {
      return 'CONFIRMED_SUCCESS';
    }
    return 'RECONCILIATION_REQUIRED';
  }

  function inspectAddResult(result) {
    if (result && typeof result.clone === 'function') {
      var retryAfter = null;
      try {
        retryAfter = result.headers && result.headers.get('Retry-After');
      } catch (e) { /* ignore */ }
      return result
        .clone()
        .json()
        .then(
          function (body) {
            return {
              status: result.status,
              body: body,
              retryAfter: retryAfter,
              result: result,
              fetch: true,
              rejected: false
            };
          },
          function () {
            return {
              status: result.status,
              body: null,
              retryAfter: retryAfter,
              result: result,
              fetch: true,
              rejected: false
            };
          }
        );
    }
    if (result && result.xhr) {
      var ra = null;
      try {
        ra = result.xhr.getResponseHeader && result.xhr.getResponseHeader('Retry-After');
      } catch (e2) { /* ignore */ }
      return Promise.resolve({
        status: result.xhr.status,
        body: result.data || shopifyErrorBody(result),
        retryAfter: ra,
        result: result,
        fetch: false,
        rejected: false
      });
    }
    return Promise.resolve({
      status: httpStatusOf(result),
      body: shopifyErrorBody(result),
      retryAfter: null,
      result: result,
      fetch: false,
      rejected: false
    });
  }

  function inspectAddError(err) {
    if (err && err.xhr) {
      var ra = null;
      try {
        ra = err.xhr.getResponseHeader && err.xhr.getResponseHeader('Retry-After');
      } catch (e) { /* ignore */ }
      return Promise.resolve({
        status: err.xhr.status || 0,
        body: shopifyErrorBody(err),
        retryAfter: ra,
        result: err,
        fetch: false,
        rejected: true
      });
    }
    return Promise.resolve({
      status: 0,
      body: null,
      retryAfter: null,
      result: err,
      fetch: false,
      rejected: true
    });
  }

  function markCartReady() {
    firstCart.phase = 'confirmed';
  }

  function releaseFirstCartWaiters() {
    var list = firstCart.waiters.slice();
    firstCart.waiters = [];
    list.forEach(function (done) { done(); });
  }

  function waitForFirstCart() {
    if (!firstCart.inflight && firstCart.phase !== 'pending') {
      return Promise.resolve();
    }
    return new Promise(function (resolve) {
      firstCart.waiters.push(resolve);
    });
  }

  function reconcileCart(gen) {
    var settled = false;
    return new Promise(function (resolve) {
      var timer = window.setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve('unknown');
      }, FIRST_CART_GET_MS);

      origFetch(root + 'cart.js', {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' }
      })
        .then(function (r) {
          if (!r.ok) throw new Error('cart.js ' + r.status);
          return r.json();
        })
        .then(function (cart) {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (gen !== firstCart.gen) {
            resolve('stale');
            return;
          }
          firstCart.lastCart = cart;
          if (cart && Number(cart.item_count) > 0) {
            markCartReady();
            invalidateCart();
            refreshCartUi(cart);
            resolve('confirmed');
            return;
          }
          // Empty, failed or timed-out GET is not proof that the add failed.
          resolve('unknown');
        })
        .catch(function () {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve(gen !== firstCart.gen ? 'stale' : 'unknown');
        });
    });
  }

  /**
   * Without a cart cookie Shopify answers parallel adds with separate carts and only
   * the last cookie survives. A timeout is not proof that the first add failed.
   *
   * idle / failed  -> this request may start the cart
   * pending        -> wait; do not send a competing add
   * unknown        -> UI may stop waiting; mutations stay locked unless cart.js
   *                   shows a confirmed cart. Empty cart.js does not unlock.
   * confirmed      -> cart cookie exists; adds may run in parallel
   */
  function withFirstCart(cart, doAdd) {
    if (cart && Number(cart.item_count) > 0) markCartReady();
    if (firstCart.phase === 'confirmed') return doAdd();

    if (firstCart.phase === 'rate_limited' && Date.now() < firstCart.rateLimitUntil) {
      return Promise.reject(firstCartRateLimitError());
    }

    if ((firstCart.phase === 'unknown' || firstCart.phase === 'rate_limited') && firstCart.inflight) {
      return Promise.reject(firstCart.phase === 'rate_limited' ? firstCartRateLimitError() : firstCartUnknownError());
    }

    if (firstCart.inflight || firstCart.phase === 'pending') {
      return waitForFirstCart().then(function () {
        if (firstCart.phase === 'unknown') return Promise.reject(firstCartUnknownError());
        if (firstCart.phase === 'rate_limited' && Date.now() < firstCart.rateLimitUntil) {
          return Promise.reject(firstCartRateLimitError());
        }
        return withFirstCart(null, doAdd);
      });
    }

    if (firstCart.phase === 'unknown' || firstCart.phase === 'rate_limited') {
      return reconcileCart(firstCart.gen).then(function (status) {
        if (status === 'confirmed') return doAdd();
        if (firstCart.phase === 'rate_limited' && Date.now() >= firstCart.rateLimitUntil) {
          firstCart.phase = 'failed';
          return doAdd();
        }
        return Promise.reject(
          firstCart.phase === 'rate_limited' ? firstCartRateLimitError() : firstCartUnknownError()
        );
      });
    }

    var gen = ++firstCart.gen;
    firstCart.phase = 'pending';
    firstCart.inflight = true;
    firstCart.beforeCart = cart || { items: [], item_count: 0 };
    var settled = false;
    var uiSettled = false;
    var resolveCaller;
    var rejectCaller;
    var caller = new Promise(function (resolve, reject) {
      resolveCaller = resolve;
      rejectCaller = reject;
    });

    function finishUi(ok, value) {
      if (uiSettled) return;
      uiSettled = true;
      if (ok) resolveCaller(value);
      else rejectCaller(value);
    }

    function releaseUnknownUi() {
      if (gen !== firstCart.gen) return;
      firstCart.phase = 'unknown';
      finishUi(false, firstCartUnknownError());
      releaseFirstCartWaiters();
    }

    var reconcileTimer = window.setTimeout(function () {
      if (gen !== firstCart.gen || settled) return;
      firstCart.phase = 'unknown';
      reconcileCart(gen);
    }, FIRST_CART_RECONCILE_MS);

    var uiTimer = window.setTimeout(function () {
      if (gen !== firstCart.gen || settled) return;
      releaseUnknownUi();
      reconcileCart(gen);
    }, FIRST_CART_UI_MS);

    function finishForCaller(info, rateLimited) {
      if (rateLimited) {
        finishUi(false, firstCartRateLimitError());
        return;
      }
      if (!info || !info.status) {
        finishUi(false, firstCartUnknownError());
        return;
      }
      if (info.fetch) finishUi(true, info.result);
      else finishUi(false, info.result);
    }

    function settleReconcile(info, rateLimited) {
      firstCart.inflight = false;
      if (rateLimited) {
        firstCart.phase = 'rate_limited';
        firstCart.rateLimitUntil = Date.now() + retryAfterMs(info && info.retryAfter);
      } else {
        firstCart.phase = 'unknown';
      }
      finishForCaller(info, rateLimited);
      var waitMs = rateLimited ? Math.max(0, firstCart.rateLimitUntil - Date.now()) : 0;
      window.setTimeout(function () {
        if (gen !== firstCart.gen) return;
        reconcileCart(gen).then(function (status) {
          if (gen !== firstCart.gen) return;
          if (status === 'confirmed') {
            releaseFirstCartWaiters();
            return;
          }
          var after = firstCart.lastCart;
          var unchanged =
            status !== 'unknown' &&
            after &&
            hadEstablishedCart(firstCart.beforeCart) &&
            cartFingerprint(after) === cartFingerprint(firstCart.beforeCart);
          if (unchanged) {
            firstCart.phase = 'failed';
            releaseFirstCartWaiters();
            return;
          }
          if (rateLimited && Date.now() >= firstCart.rateLimitUntil && status !== 'confirmed') {
            // Empty cart.js is still not proof; keep mutations locked.
            firstCart.phase = 'unknown';
          } else {
            firstCart.phase = 'unknown';
          }
          releaseFirstCartWaiters();
        });
      }, waitMs);
    }

    var request = doAdd();
    request.then(
      function (result) {
        if (gen !== firstCart.gen) return;
        window.clearTimeout(reconcileTimer);
        window.clearTimeout(uiTimer);
        settled = true;
        inspectAddResult(result).then(function (info) {
          if (gen !== firstCart.gen) return;
          var kind = classifyAddOutcome(info);
          if (kind === 'CONFIRMED_SUCCESS') {
            firstCart.inflight = false;
            markCartReady();
            if (uiSettled) reconcileCart(gen);
            finishUi(true, result);
            releaseFirstCartWaiters();
            return;
          }
          settleReconcile(info, kind === 'RATE_LIMITED');
        });
      },
      function (err) {
        if (gen !== firstCart.gen) return;
        window.clearTimeout(reconcileTimer);
        window.clearTimeout(uiTimer);
        settled = true;
        inspectAddError(err).then(function (info) {
          if (gen !== firstCart.gen) return;
          settleReconcile(info, classifyAddOutcome(info) === 'RATE_LIMITED');
        });
      }
    );
    return caller;
  }

  function afterFirstCart(hint, cart, doAdd, next) {
    return withFirstCart(cart, doAdd).then(next, function (err) {
      if (err && err.mmFirstCart) {
        showBlocked(hint, err.message || msgFirstCartUnknown());
        return { blocked: true, message: err.message || msgFirstCartUnknown() };
      }
      throw err;
    });
  }

  function showBlocked(hint, message) {
    var button = hint && hint.button;
    var form = hint && hint.form;
    var scope =
      (form && (form.closest('[data-mm-product-card], .mm-product-card, .mm-card-atc, .mm-collection-card') || form.parentElement)) ||
      (button && button.closest('[data-mm-product-card], .mm-product-card, .mm-card-atc, .productView-action, product-form'));
    var cardErr = scope && scope.querySelector('[data-mm-card-error], .mm-card-atc__error');
    if (button && window.mmAtcError && typeof window.mmAtcError.releaseButton === 'function') {
      window.mmAtcError.releaseButton(button);
    }
    if (cardErr) {
      cardErr.hidden = false;
      cardErr.classList.add('is-visible');
      cardErr.textContent = message;
    } else if (button && window.mmAtcError && typeof window.mmAtcError.show === 'function') {
      window.mmAtcError.show(button, message);
    }
    if (typeof window.showWarning === 'function' && !(scope && scope.querySelector('[data-mm-card-error], [data-mm-atc-error]'))) {
      window.showWarning(message);
    }
  }

  function changeLine(keyOrLine, quantity) {
    return origFetch(root + 'cart/change.js', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id: keyOrLine, quantity: quantity })
    }).then(function (r) {
      return r.json();
    });
  }

  function revertVariantQty(cart, variantId, available) {
    var extra = cartQtyForVariant(cart, variantId) - available;
    if (extra <= 0) return Promise.resolve(cart);

    var lines = [];
    (cart.items || []).forEach(function (item, i) {
      if (String(item.variant_id || item.id) === String(variantId)) {
        lines.push({ key: item.key || i + 1, quantity: Number(item.quantity) || 0 });
      }
    });

    var chain = Promise.resolve(cart);
    for (var i = lines.length - 1; i >= 0; i--) {
      (function (line) {
        chain = chain.then(function (current) {
          var still = cartQtyForVariant(current, variantId) - available;
          if (still <= 0) return current;
          var reduce = Math.min(line.quantity, still);
          var nextQty = Math.max(0, line.quantity - reduce);
          return changeLine(line.key, nextQty);
        });
      })(lines[i]);
    }
    return chain.then(function (next) {
      invalidateCart();
      refreshCartUi(next);
      return next;
    });
  }

  function refreshCartUi(cart) {
    if (!cart) return;
    var count = cart.item_count;
    document.querySelectorAll('[data-cart-count]').forEach(function (el) {
      el.textContent = String(count);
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
    document.dispatchEvent(new CustomEvent('cart-update', { detail: { cart: cart } }));
  }

  function verifyAfterAdd(variantId, hint) {
    return fetchCart(true).then(function (cart) {
      var limit = resolveLimit(variantId, hint);
      if (!limitApplies(limit)) return { ok: true, cart: cart };
      var qty = cartQtyForVariant(cart, variantId);
      if (qty <= limit.available) return { ok: true, cart: cart };
      return revertVariantQty(cart, variantId, limit.available).then(function (nextCart) {
        return {
          ok: false,
          cart: nextCart,
          message: msgAlready(),
          reverted: true
        };
      });
    });
  }

  function blockedPayload(message) {
    return {
      status: 422,
      message: 'Cart Error',
      description: message || msgAlready()
    };
  }

  function hintFromDom(variantId, hint) {
    hint = hint || {};
    if (!hint.form) hint.form = findFormForVariant(variantId);
    if (!hint.button && hint.form) {
      hint.button = hint.form.querySelector('[data-mm-add-to-cart], [data-btn-addtocart], [name="add"]');
    }
    return hint;
  }

  function guardAdd(variantId, quantity, hint) {
    hint = hintFromDom(variantId, hint || {});
    variantId = parseId(variantId);
    if (!Number.isFinite(variantId)) {
      return Promise.resolve({ ok: true });
    }
    return withVariantLock(variantId, function () {
      return fetchCart(true).then(function (cart) {
        var result = evaluate(variantId, quantity, cart, hint);
        if (!result.ok) {
          showBlocked(hint, result.message);
          return result;
        }
        return result;
      });
    });
  }

  function parseAddBody(init) {
    var qty = 1;
    var id = NaN;
    try {
      if (init && init.body instanceof FormData) {
        id = parseId(init.body.get('id'));
        qty = parseInt(init.body.get('quantity') || '1', 10) || 1;
      } else if (init && typeof init.body === 'string') {
        if (init.body.trim().charAt(0) === '{') {
          var json = JSON.parse(init.body);
          if (json.items && json.items[0]) {
            id = parseId(json.items[0].id);
            qty = parseInt(json.items[0].quantity || 1, 10) || 1;
          } else {
            id = parseId(json.id);
            qty = parseInt(json.quantity || 1, 10) || 1;
          }
        } else {
          var params = new URLSearchParams(init.body);
          id = parseId(params.get('id'));
          qty = parseInt(params.get('quantity') || '1', 10) || 1;
        }
      } else if (init && typeof URLSearchParams !== 'undefined' && init.body instanceof URLSearchParams) {
        id = parseId(init.body.get('id'));
        qty = parseInt(init.body.get('quantity') || '1', 10) || 1;
      } else if (init && init.body && typeof init.body === 'object' && !(init.body instanceof Blob)) {
        id = parseId(init.body.id);
        qty = parseInt(init.body.quantity || 1, 10) || 1;
      }
    } catch (e) { /* ignore */ }
    return { id: id, quantity: qty };
  }

  function resolveAddPayload(input, init) {
    var parsed = parseAddBody(init);
    if (Number.isFinite(parsed.id)) return Promise.resolve(parsed);
    if (typeof Request !== 'undefined' && input instanceof Request) {
      return input
        .clone()
        .text()
        .then(function (text) {
          var fromText = parseAddBody({ body: text });
          if (Number.isFinite(fromText.id)) return fromText;
          return input
            .clone()
            .formData()
            .then(function (fd) {
              return parseAddBody({ body: fd });
            })
            .catch(function () {
              return fromText;
            });
        })
        .catch(function () {
          return parsed;
        });
    }
    return Promise.resolve(parsed);
  }

  function finishUnknownVerify(id, hint, result) {
    var fallbackHint = hintFromDom(id, hint || {});
    return verifyAfterAdd(id, fallbackHint).then(
      function (verified) {
        invalidateCart();
        if (!verified.ok) {
          showBlocked(fallbackHint, verified.message || msgAlready());
          return {
            blocked: true,
            message: verified.message || msgAlready(),
            cart: verified.cart,
            result: result
          };
        }
        return { blocked: false, result: result, cart: verified.cart };
      },
      function () {
        return { blocked: false, result: result };
      }
    );
  }

  function verifyUnknownAdd(result, hint) {
    if (result && result.data && (result.data.variant_id || result.data.id) && !result.data.status) {
      var packId = parseId(result.data.variant_id || result.data.id);
      if (Number.isFinite(packId)) return finishUnknownVerify(packId, hint, result);
    }
    if (!result || typeof result.clone !== 'function') {
      return Promise.resolve({ blocked: false, result: result });
    }
    return result
      .clone()
      .json()
      .then(function (data) {
        if (!data || data.status) return { blocked: false, result: result };
        var id = parseId(data.variant_id || data.id);
        if (!Number.isFinite(id)) return { blocked: false, result: result };
        return finishUnknownVerify(id, hint, result);
      })
      .catch(function () {
        return { blocked: false, result: result };
      });
  }

  function parseJqueryData(data) {
    if (data == null) return { id: NaN, quantity: 1 };
    if (typeof data === 'string') return parseAddBody({ body: data });
    if (typeof FormData !== 'undefined' && data instanceof FormData) return parseAddBody({ body: data });
    if (typeof data === 'object') {
      if (data.items && data.items[0]) {
        return {
          id: parseId(data.items[0].id),
          quantity: parseInt(data.items[0].quantity || 1, 10) || 1
        };
      }
      return {
        id: parseId(data.id),
        quantity: parseInt(data.quantity || 1, 10) || 1
      };
    }
    return { id: NaN, quantity: 1 };
  }

  function isCartAddUrl(url) {
    return /\/cart\/add(\.js)?(\?|$)/.test(String(url || ''));
  }

  function runLockedAdd(variantId, quantity, hint, doAdd) {
    hint = hintFromDom(variantId, hint || {});
    variantId = parseId(variantId);
    if (!Number.isFinite(variantId)) {
      return afterFirstCart(hint, null, doAdd, function (result) {
        return verifyUnknownAdd(result, hint);
      });
    }
    return withVariantLock(variantId, function () {
      return fetchCart(true)
        .then(
          function (cart) {
            var gate = evaluate(variantId, quantity, cart, hint);
            if (!gate.ok) {
              showBlocked(hint, gate.message);
              return { blocked: true, message: gate.message, cart: cart };
            }
            return afterFirstCart(hint, cart, doAdd, function (result) {
              if (result && typeof result.ok === 'boolean' && !result.ok) {
                return Promise.resolve({ blocked: false, result: result });
              }
              if (result && result.xhr && result.xhr.status && (result.xhr.status < 200 || result.xhr.status >= 300)) {
                return Promise.resolve({ blocked: false, result: result });
              }
              return verifyAfterAdd(variantId, hint).then(
                function (verified) {
                  invalidateCart();
                  if (!verified.ok) {
                    showBlocked(hint, verified.message || msgAlready());
                    return {
                      blocked: true,
                      message: verified.message || msgAlready(),
                      cart: verified.cart,
                      result: result
                    };
                  }
                  return { blocked: false, result: result, cart: verified.cart };
                },
                function () {
                  return { blocked: false, result: result };
                }
              );
            });
          },
          function () {
            // cart.js unavailable: still let Shopify answer the add.
            return afterFirstCart(hint, null, doAdd, function (result) {
              return { blocked: false, result: result };
            });
          }
        );
    });
  }

  function patchFetch() {
    window.fetch = function (input, init) {
      init = init || {};
      var url = typeof input === 'string' ? input : input && input.url;
      if (!isCartAddUrl(url) || init.__mmInventoryBypass) {
        return origFetch(input, init);
      }
      return resolveAddPayload(input, init).then(function (parsed) {
        var hint = hintFromDom(parsed.id, {});
        return runLockedAdd(parsed.id, parsed.quantity, hint, function () {
          return origFetch(input, init);
        }).then(function (outcome) {
          if (outcome.blocked) {
            return new Response(JSON.stringify(blockedPayload(outcome.message)), {
              status: 422,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          return outcome.result;
        });
      });
    };
  }

  function fakeJqXhr(message) {
    var payload = blockedPayload(message);
    return {
      status: 422,
      statusText: 'error',
      responseText: JSON.stringify(payload),
      responseJSON: payload
    };
  }

  function patchJqueryAjax() {
    if (patchedJquery || !window.jQuery || typeof window.jQuery.ajax !== 'function') return;
    if (window.jQuery.ajax.__mmInventory) {
      patchedJquery = true;
      return;
    }
    patchedJquery = true;
    var $ = window.jQuery;
    var origAjax = $.ajax;
    function wrappedAjax(url, options) {
      var opts;
      var requestUrl;
      if (typeof url === 'object') {
        opts = url;
        requestUrl = opts && opts.url;
      } else {
        opts = options || {};
        requestUrl = url || opts.url;
      }
      if (!isCartAddUrl(requestUrl) || (opts && opts.__mmInventoryBypass)) {
        return origAjax.apply($, arguments);
      }

      var parsed = parseJqueryData(opts.data);
      var hint = hintFromDom(parsed.id, {});
      var dfd = $.Deferred();
      var jqXHR = dfd.promise();
      jqXHR.abort = function () {};
      jqXHR.readyState = 1;

      runLockedAdd(parsed.id, parsed.quantity, hint, function () {
        return new Promise(function (resolve, reject) {
          var inner = {};
          var key;
          for (key in opts) {
            if (Object.prototype.hasOwnProperty.call(opts, key)) inner[key] = opts[key];
          }
          inner.success = undefined;
          inner.error = undefined;
          inner.complete = undefined;
          origAjax.call($, inner).done(function (data, textStatus, xhr) {
            resolve({ data: data, textStatus: textStatus, xhr: xhr });
          }).fail(function (xhr, textStatus, errorThrown) {
            reject({ xhr: xhr, textStatus: textStatus, errorThrown: errorThrown });
          });
        });
      })
        .then(function (outcome) {
          if (outcome.blocked) {
            var fake = fakeJqXhr(outcome.message);
            if (typeof opts.error === 'function') opts.error(fake, 'error', outcome.message);
            if (typeof opts.complete === 'function') opts.complete(fake, 'error');
            dfd.reject(fake, 'error', outcome.message);
            return;
          }
          var pack = outcome.result || {};
          if (typeof opts.success === 'function') opts.success(pack.data, pack.textStatus, pack.xhr);
          if (typeof opts.complete === 'function') opts.complete(pack.xhr, pack.textStatus);
          dfd.resolve(pack.data, pack.textStatus, pack.xhr);
        })
        .catch(function (err) {
          var xhr = err && err.xhr ? err.xhr : fakeJqXhr(strings().generic);
          var textStatus = (err && err.textStatus) || 'error';
          var thrown = (err && err.errorThrown) || textStatus;
          if (typeof opts.error === 'function') opts.error(xhr, textStatus, thrown);
          if (typeof opts.complete === 'function') opts.complete(xhr, textStatus);
          dfd.reject(xhr, textStatus, thrown);
        });

      return jqXHR;
    }
    wrappedAjax.__mmInventory = true;
    $.ajax = wrappedAjax;
  }

  function patchShopifyAddItem() {
    if (patchedShopify || !window.Shopify || typeof window.Shopify.addItem !== 'function') return;
    patchedShopify = true;
    var orig = window.Shopify.addItem;
    window.Shopify.addItem = function (variant_id, quantity, $target, callback, input) {
      var button = $target && $target.get ? $target.get(0) : $target;
      var form = button && button.closest ? button.closest('form') : null;
      var hint = hintFromDom(variant_id, { button: button, form: form });
      var self = this;
      guardAdd(variant_id, quantity || 1, hint).then(function (gate) {
        if (!gate.ok) {
          if ($target && $target.removeClass) $target.removeClass('is-loading');
          if (button) {
            button.classList.remove('is-loading');
            button.removeAttribute('aria-busy');
          }
          return;
        }
        orig.call(self, variant_id, quantity, $target, function (lineItem) {
          window.mmInventory.verifyAfterAdd(variant_id, hint).then(function (verified) {
            if (!verified.ok) {
              showBlocked(hint, verified.message || msgAlready());
              if ($target && $target.removeClass) $target.removeClass('is-loading');
              if (button) {
                button.classList.remove('is-loading');
                button.removeAttribute('aria-busy');
              }
              return;
            }
            if (typeof callback === 'function') callback(lineItem);
            else if (window.Shopify && typeof window.Shopify.onItemAdded === 'function') {
              window.Shopify.onItemAdded(lineItem);
            }
          });
        }, input);
      });
    };
  }

  function syncPdpRemaining() {
    fetchCart(false).then(function (cart) {
      document.querySelectorAll('.productView .quantity__input[data-inventory-quantity]').forEach(function (input) {
        var available = parseInt(input.getAttribute('data-inventory-quantity'), 10);
        if (!Number.isFinite(available) || available < 0) return;
        var variantInput =
          document.querySelector('form[action*="/cart/add"] [name="id"], form.product-form [name="id"]');
        var variantId = variantInput && variantInput.value;
        if (!variantId) return;
        var inCart = cartQtyForVariant(cart, variantId);
        var remaining = Math.max(0, available - inCart);
        input.setAttribute('data-mm-remaining', String(remaining));
      });
    }).catch(function () {});
  }

  function boot() {
    patchFetch();
    patchJqueryAjax();
    patchShopifyAddItem();
    syncPdpRemaining();
  }

  document.addEventListener('cart-update', function () {
    invalidateCart();
    syncPdpRemaining();
  });
  document.addEventListener('cart:updated', function () {
    invalidateCart();
    syncPdpRemaining();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
  window.addEventListener('load', function () {
    patchJqueryAjax();
    patchShopifyAddItem();
  });

  window.mmInventory = {
    evaluate: evaluate,
    guardAdd: guardAdd,
    cartQtyForVariant: cartQtyForVariant,
    resolveLimit: resolveLimit,
    fetchCart: fetchCart,
    invalidateCart: invalidateCart,
    verifyAfterAdd: verifyAfterAdd,
    msgAlready: msgAlready
  };
})();
