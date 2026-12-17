/**
 * MOTHER & ME — MM-013 cart / drawer quantity validation.
 * Same rules as MM-012/MM-012.1 PDP: no silent clamp/truncate; block Shopify updates until valid.
 */
(function () {
  'use strict';

  var i18n = window.mmProductQuantityI18n || window.mmCartQuantityI18n || {};

  function msgInvalid() {
    return i18n.invalid || 'გთხოვთ, მიუთითოთ მთელი დადებითი რაოდენობა.';
  }
  function msgMin() {
    return i18n.min || 'მინიმალური რაოდენობაა 1.';
  }
  function msgMax(max) {
    var template = i18n.max || 'მარაგში ხელმისაწვდომია მხოლოდ {{ max }} ერთეული.';
    return String(template).replace(/\{\{\s*max\s*\}\}/g, String(max));
  }

  function isIntegerString(raw) {
    return /^\d+$/.test(String(raw || '').trim());
  }

  function parsePositiveInt(raw) {
    if (!isIntegerString(raw)) return NaN;
    var n = parseInt(String(raw).trim(), 10);
    return Number.isFinite(n) && n >= 1 ? n : NaN;
  }

  function inventoryMax(input) {
    var maxAttr = input.getAttribute('max');
    var inv = parseInt(input.dataset.inventoryQuantity, 10);
    if (maxAttr != null && maxAttr !== '' && Number(maxAttr) > 0) return parseInt(maxAttr, 10);
    if (Number.isFinite(inv) && inv > 0) return inv;
    return NaN;
  }

  function evaluateRaw(raw, max) {
    raw = String(raw ?? '').trim();
    if (raw === '') return { ok: false, reason: 'empty', message: msgMin() };
    if (!isIntegerString(raw) || (raw.length > 1 && raw.charAt(0) === '0')) {
      return { ok: false, reason: 'invalid', message: msgInvalid() };
    }
    var value = parseInt(raw, 10);
    if (!Number.isFinite(value) || value < 1) {
      return { ok: false, reason: 'min', message: msgMin() };
    }
    if (Number.isFinite(max) && value > max) {
      return { ok: false, reason: 'max', max: max, message: msgMax(max) };
    }
    return { ok: true, value: value, message: '' };
  }

  function evaluate(input) {
    return evaluateRaw(input.value, inventoryMax(input));
  }

  function isCartQtyInput(el) {
    return !!(el && el.matches && el.matches('[data-cart-quantity], .cart-item-qty-input'));
  }

  function lineKey(input) {
    return String(input.dataset.line || input.dataset.cartQuantityId || input.id || '');
  }

  function siblingInputs(input) {
    var key = lineKey(input);
    if (!key) return [input];
    return Array.prototype.slice
      .call(document.querySelectorAll('[data-cart-quantity]'))
      .filter(function (el) {
        return lineKey(el) === key;
      });
  }

  function ensureErrorEl(input) {
    var id = input.id || 'cart-qty-mm';
    var errId = id + '-mm-error';
    var existing = document.getElementById(errId);
    if (existing) return existing;

    var host =
      input.closest('cart-update-quantity') ||
      input.closest('.cart-item-qty') ||
      input.closest('.previewCartItem-qty') ||
      input.parentElement;
    if (!host) return null;

    var p = document.createElement('p');
    p.id = errId;
    p.className = 'mm-qty-error';
    p.setAttribute('role', 'alert');
    p.hidden = true;
    host.appendChild(p);

    var described = [input.getAttribute('aria-describedby'), errId].filter(Boolean).join(' ').trim();
    input.setAttribute('aria-describedby', described);

    // Mirror into existing drawer/page row alert if present
    var row = input.closest('.previewCartItem, .cart-item');
    if (row) {
      var rowErr = row.querySelector('.mm-cart-item-error');
      if (rowErr && !rowErr.id) rowErr.id = id + '-mm-row-error';
    }
    return p;
  }

  function showError(input, message) {
    var err = ensureErrorEl(input);
    var row = input.closest('.previewCartItem, .cart-item');
    var rowErr = row && row.querySelector('.mm-cart-item-error');

    siblingInputs(input).forEach(function (inp) {
      if (message) {
        inp.setAttribute('aria-invalid', 'true');
        inp.classList.add('is-mm-qty-invalid');
        inp.dataset.mmQtyState = 'invalid';
      } else {
        inp.removeAttribute('aria-invalid');
        inp.classList.remove('is-mm-qty-invalid');
        inp.dataset.mmQtyState = 'valid';
      }
    });

    if (err) {
      if (message) {
        err.textContent = message;
        err.hidden = false;
      } else {
        err.textContent = '';
        err.hidden = true;
      }
    }
    if (rowErr) {
      if (message) {
        rowErr.textContent = message;
        rowErr.hidden = false;
      } else {
        rowErr.textContent = '';
        rowErr.hidden = true;
      }
    }
  }

  function updatePlusMinus(input) {
    siblingInputs(input).forEach(function (inp) {
      var host =
        inp.closest('cart-update-quantity') ||
        inp.closest('.cart-item-qty') ||
        inp.closest('.previewCartItem-qty') ||
        inp.parentElement;
      if (!host) return;
      var plus = host.querySelector('.plus.btn-quantity, [data-plus-quantity-cart]');
      var minus = host.querySelector('.minus.btn-quantity, [data-minus-quantity-cart]');
      var max = inventoryMax(inp);
      var value = parsePositiveInt(inp.value);
      if (plus) {
        var atMax = Number.isFinite(max) && Number.isFinite(value) && value >= max;
        plus.setAttribute('aria-disabled', atMax ? 'true' : 'false');
        if ('disabled' in plus) plus.disabled = !!atMax;
        plus.classList.toggle('is-mm-qty-disabled', !!atMax);
      }
      if (minus) {
        var atMin = !Number.isFinite(value) || value <= 1;
        minus.setAttribute('aria-disabled', atMin ? 'true' : 'false');
        if ('disabled' in minus) minus.disabled = !!atMin;
        minus.classList.toggle('is-mm-qty-disabled', !!atMin);
      }
    });
  }

  function rememberConfirmed(input, value) {
    siblingInputs(input).forEach(function (inp) {
      inp.dataset.mmLastConfirmed = String(value);
      inp.dataset.mmLastValid = String(value);
    });
  }

  function applyValidVisual(input, value) {
    siblingInputs(input).forEach(function (inp) {
      inp.value = String(value);
    });
    rememberConfirmed(input, value);
    showError(input, '');
    updatePlusMinus(input);
  }

  function restoreConfirmed(input) {
    var confirmed = parsePositiveInt(input.dataset.mmLastConfirmed) || parsePositiveInt(input.dataset.mmLastValid);
    if (!Number.isFinite(confirmed)) confirmed = 1;
    applyValidVisual(input, confirmed);
  }

  /**
   * Capture-phase gate: stop theme.js parseInt/clamp from reaching Shopify.changeItem.
   */
  function onCartQtyChange(event) {
    var input = event.target;
    if (!isCartQtyInput(input)) return;
    if (input.closest('.quick-order-list__contents')) return;

    var result = evaluate(input);
    if (!result.ok) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      showError(input, result.message);
      updatePlusMinus(input);
      // Keep typed invalid value visible; cart qty stays at last confirmed (no Ajax).
      return false;
    }

    applyValidVisual(input, result.value);
    // Allow theme.js / Shopify.changeItem to proceed with integer value.
  }

  function onCartQtyInput(event) {
    var input = event.target;
    if (!isCartQtyInput(input)) return;
    if (input.closest('.quick-order-list__contents')) return;
    var result = evaluate(input);
    if (!result.ok) {
      showError(input, result.message);
      updatePlusMinus(input);
      return;
    }
    showError(input, '');
    updatePlusMinus(input);
  }

  function onPlusMinusClick(event) {
    var btn = event.target.closest('.btn-quantity, [data-plus-quantity-cart], [data-minus-quantity-cart]');
    if (!btn) return;
    var host =
      btn.closest('cart-update-quantity') ||
      btn.closest('.cart-item-qty') ||
      btn.closest('.previewCartItem-qty');
    if (!host) return;
    var input = host.querySelector('[data-cart-quantity], .quantity');
    if (!input || !isCartQtyInput(input)) return;
    if (input.closest('.quick-order-list__contents')) return;

    var isPlus = btn.matches('.plus, [data-plus-quantity-cart]');
    var isMinus = btn.matches('.minus, [data-minus-quantity-cart]');
    if (!isPlus && !isMinus) return;

    var current = parsePositiveInt(input.value);
    if (!Number.isFinite(current)) {
      // Invalid typed value — don't step; require correction
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      var bad = evaluate(input);
      showError(input, bad.message || msgInvalid());
      return;
    }

    var max = inventoryMax(input);
    if (isPlus && Number.isFinite(max) && current >= max) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      showError(input, msgMax(max));
      updatePlusMinus(input);
      return;
    }
    if (isMinus && current <= 1) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      showError(input, msgMin());
      updatePlusMinus(input);
      return;
    }

    // Let UpdateQuantity adjust value; our change handler validates before Ajax.
    // Clear error optimistically for valid step.
    showError(input, '');
  }

  function enhanceInput(input) {
    if (!isCartQtyInput(input)) return;
    if (input.closest('.quick-order-list__contents')) return;

    input.setAttribute('step', '1');
    input.setAttribute('min', '1');
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('pattern', '[0-9]*');

    var max = inventoryMax(input);
    if (Number.isFinite(max)) input.setAttribute('max', String(max));

    var confirmed = parsePositiveInt(input.value) || 1;
    if (!input.dataset.mmLastConfirmed) {
      input.dataset.mmLastConfirmed = String(confirmed);
    }
    ensureErrorEl(input);
    updatePlusMinus(input);

    var host =
      input.closest('cart-update-quantity') ||
      input.closest('.cart-item-qty') ||
      input.closest('.previewCartItem-qty');
    if (host) {
      var plus = host.querySelector('.plus.btn-quantity, [data-plus-quantity-cart]');
      var minus = host.querySelector('.minus.btn-quantity, [data-minus-quantity-cart]');
      if (plus) {
        plus.setAttribute('role', 'button');
        plus.setAttribute('tabindex', '0');
        if (!plus.getAttribute('aria-label')) {
          plus.setAttribute('aria-label', i18n.plus || 'გაზრდა');
        }
      }
      if (minus) {
        minus.setAttribute('role', 'button');
        minus.setAttribute('tabindex', '0');
        if (!minus.getAttribute('aria-label')) {
          minus.setAttribute('aria-label', i18n.minus || 'შემცირება');
        }
      }
    }
  }

  function enhanceAll() {
    document.querySelectorAll('[data-cart-quantity]').forEach(enhanceInput);
  }

  function onCartRejected(event) {
    var detail = event.detail || {};
    var row = detail.row;
    var message = detail.message;
    var input =
      (row && row.querySelector('[data-cart-quantity]')) ||
      document.querySelector('[data-cart-quantity][data-index="' + detail.index + '"]');
    if (!input) return;
    if (message) showError(input, message);
    restoreConfirmed(input);
  }

  function onCartUpdated(event) {
    // After successful Shopify update, sync lastConfirmed from rendered inputs / cart payload
    var cart = event && event.detail;
    window.setTimeout(function () {
      enhanceAll();
      if (!cart || !cart.items) return;
      document.querySelectorAll('[data-cart-quantity]').forEach(function (input) {
        var key = input.dataset.line;
        var item =
          cart.items &&
          cart.items.find(function (it) {
            return String(it.key) === String(key) || String(it.id) === String(input.dataset.cartQuantityId);
          });
        if (item && Number.isFinite(item.quantity)) {
          rememberConfirmed(input, item.quantity);
          if (input.dataset.mmQtyState !== 'invalid') {
            input.value = String(item.quantity);
            showError(input, '');
          }
          updatePlusMinus(input);
        }
      });
    }, 0);
  }

  // Patch UpdateQuantity so plus/minus never silent-clamp overstock / decimals
  function patchUpdateQuantity() {
    var Ctor = customElements.get('cart-update-quantity');
    if (!Ctor || Ctor.prototype.__mm013Patched) return;
    var proto = Ctor.prototype;
    var original = proto.onButtonClick;
    proto.onButtonClick = function (event) {
      var $target = event.target;
      var el_input = $target.parentElement && $target.parentElement.querySelector('.quantity');
      if (!el_input || !el_input.hasAttribute('data-cart-quantity')) {
        return original.call(this, event);
      }

      event.preventDefault();
      var value = parsePositiveInt(el_input.value);
      if (!Number.isFinite(value)) {
        var bad = evaluate(el_input);
        showError(el_input, bad.message || msgInvalid());
        return;
      }

      var inStockNumber = inventoryMax(el_input);
      var newVal = value;
      if ($target.matches('.plus') || $target.closest('.plus')) newVal = value + 1;
      else if ($target.matches('.minus') || $target.closest('.minus')) newVal = value - 1;

      if (newVal < 1) {
        showError(el_input, msgMin());
        updatePlusMinus(el_input);
        return;
      }
      if (Number.isFinite(inStockNumber) && newVal > inStockNumber) {
        showError(el_input, msgMax(inStockNumber));
        updatePlusMinus(el_input);
        return;
      }

      el_input.value = String(newVal);
      showError(el_input, '');
      updatePlusMinus(el_input);

      if (typeof this.changeCart === 'number') clearTimeout(this.changeCart);
      var self = this;
      this.changeCart = setTimeout(function () {
        self.input.dispatchEvent(self.changeEvent);
      }, 350);
    };
    proto.__mm013Patched = true;
  }

  document.addEventListener('change', onCartQtyChange, true);
  document.addEventListener('input', onCartQtyInput, true);
  document.addEventListener('click', onPlusMinusClick, true);
  document.addEventListener('mm:cart-qty-rejected', onCartRejected);
  document.addEventListener('cart-update', onCartUpdated);

  function boot() {
    patchUpdateQuantity();
    enhanceAll();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
  window.addEventListener('load', patchUpdateQuantity);
  document.addEventListener('shopify:section:load', boot);

  // Expose for tests / PDP alignment
  window.mmCartQty = {
    evaluate: evaluate,
    evaluateRaw: evaluateRaw,
    restoreConfirmed: restoreConfirmed,
    enhanceAll: enhanceAll
  };
})();
