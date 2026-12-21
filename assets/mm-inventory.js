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
  var origFetch = window.fetch.bind(window);
  var patchedShopify = false;

  function strings() {
    return window.mmAtcErrorStrings || {};
  }

  function msgAlready() {
    return (
      strings().alreadyInCart ||
      'ამ პროდუქტის ხელმისაწვდომი რაოდენობა უკვე კალათაშია.'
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
      window['quick_shop_policy_array_' + productId]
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
      window['quick_shop_inven_array_' + productId]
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

  /**
   * @returns {{ tracked: boolean, policy: string, available: number } | null}
   */
  function resolveLimit(variantId, hint) {
    hint = hint || {};
    var form = hint.form || null;
    var button = hint.button || null;
    if (!form && variantId) {
      form =
        document.querySelector('[data-mm-product-form][data-mm-variant-id="' + variantId + '"]') ||
        document.querySelector('form[data-mm-product-form] input[name="id"][value="' + variantId + '"]') &&
          document.querySelector('form[data-mm-product-form] input[name="id"][value="' + variantId + '"]').closest('form');
    }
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
    // Deny (or unknown policy with a known positive stock): enforce displayed stock.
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
      .then(function (r) { return r.json(); })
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

  function showBlocked(hint, message) {
    var button = hint && hint.button;
    var form = hint && hint.form;
    if (button && window.mmAtcError && typeof window.mmAtcError.show === 'function') {
      window.mmAtcError.show(button, message);
      window.mmAtcError.releaseButton(button);
    }
    var scope =
      (form && (form.closest('[data-mm-product-card], .mm-product-card, .mm-card-atc, .mm-collection-card') || form.parentElement)) ||
      (button && button.closest('[data-mm-product-card], .mm-product-card, .mm-card-atc, .productView-action, product-form'));
    if (scope) {
      var cardErr = scope.querySelector('[data-mm-card-error], .mm-card-atc__error');
      if (cardErr) {
        cardErr.hidden = false;
        cardErr.classList.add('is-visible');
        cardErr.textContent = message;
      }
    }
    if (typeof window.showWarning === 'function' && !(scope && scope.querySelector('[data-mm-card-error], [data-mm-atc-error]'))) {
      window.showWarning(message);
    }
  }

  function revertVariantQty(cart, variantId, available) {
    var line = 0;
    var idx = 0;
    (cart.items || []).forEach(function (item, i) {
      if (!line && String(item.variant_id || item.id) === String(variantId)) {
        line = i + 1;
        idx = i;
      }
    });
    if (!line) return Promise.resolve(cart);
    var body = JSON.stringify({ line: line, quantity: available });
    return origFetch(root + 'cart/change.js', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body
    })
      .then(function (r) { return r.json(); })
      .then(function (next) {
        invalidateCart();
        return next;
      });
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

  function guardAdd(variantId, quantity, hint) {
    hint = hint || {};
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

  function parseAddBody(init, input) {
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
      }
    } catch (e) { /* ignore */ }
    return { id: id, quantity: qty };
  }

  function isCartAddUrl(url) {
    return /\/cart\/add(\.js)?(\?|$)/.test(String(url || ''));
  }

  function patchFetch() {
    window.fetch = function (input, init) {
      init = init || {};
      var url = typeof input === 'string' ? input : input && input.url;
      if (!isCartAddUrl(url) || init.__mmInventoryBypass) {
        return origFetch(input, init);
      }
      var parsed = parseAddBody(init, input);
      var hint = { form: null, button: null };
      return guardAdd(parsed.id, parsed.quantity, hint).then(function (gate) {
        if (!gate.ok) {
          var payload = {
            status: 422,
            message: 'Cart Error',
            description: gate.message
          };
          return new Response(JSON.stringify(payload), {
            status: 422,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return origFetch(input, init).then(function (response) {
          return response
            .clone()
            .json()
            .then(function (data) {
              if (!response.ok || (data && (data.status || data.message === 'Cart Error'))) {
                invalidateCart();
                return response;
              }
              return verifyAfterAdd(parsed.id, hint).then(function (verified) {
                invalidateCart();
                if (!verified.ok) {
                  var blocked = {
                    status: 422,
                    message: 'Cart Error',
                    description: verified.message || msgAlready()
                  };
                  return new Response(JSON.stringify(blocked), {
                    status: 422,
                    headers: { 'Content-Type': 'application/json' }
                  });
                }
                document.dispatchEvent(new CustomEvent('cart-update', { detail: verified.cart }));
                return response;
              });
            })
            .catch(function () {
              return response;
            });
        });
      });
    };
  }

  function patchShopifyAddItem() {
    if (patchedShopify || !window.Shopify || typeof window.Shopify.addItem !== 'function') return;
    patchedShopify = true;
    var orig = window.Shopify.addItem;
    window.Shopify.addItem = function (variant_id, quantity, $target, callback, input) {
      var button = $target && $target.get ? $target.get(0) : $target;
      var form = button && button.closest ? button.closest('form') : null;
      var hint = { button: button, form: form };
      var self = this;
      var args = arguments;
      guardAdd(variant_id, quantity || 1, hint).then(function (gate) {
        if (!gate.ok) {
          if (button) {
            button.classList.remove('is-loading');
            button.removeAttribute('aria-busy');
          }
          return;
        }
        orig.apply(self, args);
        // After theme success path, verify authoritative cart (Ajax may oversell).
        window.setTimeout(function () {
          verifyAfterAdd(variant_id, hint).then(function (verified) {
            invalidateCart();
            if (!verified.ok) {
              showBlocked(hint, verified.message || msgAlready());
              if (window.halo && typeof window.halo.updateSidebarCart === 'function' && verified.cart) {
                window.halo.updateSidebarCart(verified.cart);
              }
              document.dispatchEvent(new CustomEvent('cart-update', { detail: verified.cart }));
            }
          });
        }, 50);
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
        // Keep MM-012 max as total stock; ATC guard uses remaining.
      });
    }).catch(function () {});
  }

  function boot() {
    patchFetch();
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
  window.addEventListener('load', patchShopifyAddItem);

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
