/**
 * MOTHER & ME — MM-012 / MM-012.1 PDP quantity validation.
 * Authoritative state: do not silently restore or clamp before ATC.
 */
(function () {
  'use strict';

  var i18n = window.mmProductQuantityI18n || {};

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

  function scopeRoot(el) {
    return el.closest('.productView, .product-details, [data-product-container], main') || document;
  }

  function qtyInputsIn(scope) {
    return Array.prototype.slice.call(
      scope.querySelectorAll(
        'quantity-input .quantity__input, .quantity__group .quantity__input, .productView-quantity .quantity__input'
      )
    );
  }

  function inventoryMax(input) {
    var maxAttr = input.getAttribute('max');
    var inv = parseInt(input.dataset.inventoryQuantity, 10);
    if (maxAttr != null && maxAttr !== '' && Number(maxAttr) > 0) return parseInt(maxAttr, 10);
    if (Number.isFinite(inv) && inv > 0) return inv;
    return NaN;
  }

  function ensureErrorEl(input) {
    var id = input.id || 'quantity-mm';
    var errId = id + '-mm-error';
    var existing = document.getElementById(errId);
    if (existing) return existing;
    var host = input.closest('quantity-input') || input.closest('.quantity__group') || input.parentElement;
    if (!host) return null;
    var p = document.createElement('p');
    p.id = errId;
    p.className = 'mm-qty-error';
    p.setAttribute('role', 'alert');
    p.hidden = true;
    host.appendChild(p);
    var described = [input.getAttribute('aria-describedby'), errId].filter(Boolean).join(' ').trim();
    input.setAttribute('aria-describedby', described);
    return p;
  }

  function showError(input, message) {
    var err = ensureErrorEl(input);
    if (!err) return;
    if (message) {
      err.textContent = message;
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.classList.add('is-mm-qty-invalid');
      input.dataset.mmQtyState = 'invalid';
    } else {
      err.textContent = '';
      err.hidden = true;
      input.removeAttribute('aria-invalid');
      input.classList.remove('is-mm-qty-invalid');
      input.dataset.mmQtyState = 'valid';
    }
  }

  function setAtcBlocked(scope, blocked) {
    var buttons = scope.querySelectorAll(
      '#product-add-to-cart, [data-btn-addtocart], [data-mm-sticky-atc], form[data-type="add-to-cart-form"] [name="add"]'
    );
    buttons.forEach(function (btn) {
      if (blocked) {
        btn.setAttribute('data-mm-qty-blocked', '1');
        btn.setAttribute('aria-disabled', 'true');
      } else {
        btn.removeAttribute('data-mm-qty-blocked');
        if (btn.getAttribute('aria-disabled') === 'true' && !btn.disabled) {
          btn.removeAttribute('aria-disabled');
        }
      }
    });
  }

  function syncValid(scope, value) {
    qtyInputsIn(scope).forEach(function (inp) {
      inp.value = String(value);
      inp.dataset.mmLastValid = String(value);
      inp.dataset.mmQtyState = 'valid';
      if (!inp.getAttribute('step')) inp.setAttribute('step', '1');
      if (!inp.getAttribute('min')) inp.setAttribute('min', '1');
    });
  }

  function updatePlusMinus(input) {
    var host = input.closest('quantity-input') || input.closest('.quantity__container') || input.parentElement;
    if (!host) return;
    var plus = host.querySelector('button[name="plus"], .plus.btn-quantity');
    var minus = host.querySelector('button[name="minus"], .minus.btn-quantity');
    var max = inventoryMax(input);
    var value = parsePositiveInt(input.value);
    if (plus) {
      var atMax = Number.isFinite(max) && Number.isFinite(value) && value >= max;
      plus.disabled = !!atMax;
      plus.setAttribute('aria-disabled', atMax ? 'true' : 'false');
    }
    if (minus) {
      var atMin = Number.isFinite(value) && value <= 1;
      minus.disabled = !!atMin;
      minus.setAttribute('aria-disabled', atMin ? 'true' : 'false');
    }
  }

  /**
   * Evaluate raw field value. Does NOT mutate the input.
   * @returns {{ ok: boolean, value?: number, reason?: string, max?: number, message: string }}
   */
  function evaluate(input) {
    var raw = String(input.value ?? '').trim();
    if (raw === '') {
      return { ok: false, reason: 'empty', message: msgMin() };
    }
    if (!isIntegerString(raw) || (raw.length > 1 && raw.charAt(0) === '0')) {
      return { ok: false, reason: 'invalid', message: msgInvalid() };
    }
    var value = parseInt(raw, 10);
    if (!Number.isFinite(value) || value < 1) {
      return { ok: false, reason: 'min', message: msgMin() };
    }
    var max = inventoryMax(input);
    if (Number.isFinite(max) && value > max) {
      return { ok: false, reason: 'max', max: max, message: msgMax(max) };
    }
    return { ok: true, value: value, message: '' };
  }

  function applyEvaluation(input, result) {
    var scope = scopeRoot(input);
    if (!result.ok) {
      showError(input, result.message);
      setAtcBlocked(scope, true);
      updatePlusMinus(input);
      return false;
    }
    showError(input, '');
    syncValid(scope, result.value);
    setAtcBlocked(scope, false);
    updatePlusMinus(input);
    return true;
  }

  function onQtyEvent(event) {
    var input = event.target;
    if (!input || !input.classList || !input.classList.contains('quantity__input')) return;
    if (input.closest('[data-cart-quantity], .cart-item-qty-input, #halo-cart-sidebar')) return;

    // Never restore/clamp on input/change/blur — keep customer-typed value
    var result = evaluate(input);
    applyEvaluation(input, result);

    // If valid, let Ella's change handler update subtotal (it will re-read the value).
    // If invalid, variants.js returns early and leaves last valid subtotal on screen.
  }

  function blockIfInvalid(event) {
    var btn = event.target.closest(
      '#product-add-to-cart, [data-btn-addtocart], [data-mm-sticky-atc], form[data-type="add-to-cart-form"] [name="add"]'
    );
    var form = event.target.closest && event.target.closest('form[data-type="add-to-cart-form"]');
    if (!btn && !(event.type === 'submit' && form)) return;

    var scope = scopeRoot(btn || form);
    var inputs = qtyInputsIn(scope);
    if (!inputs.length) return;
    var primary = inputs[0];
    var result = evaluate(primary);

    if (!result.ok) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      applyEvaluation(primary, result);
      primary.focus();
      return false;
    }

    // Only sync when valid — submitted qty matches visible
    syncValid(scope, result.value);
    setAtcBlocked(scope, false);
  }

  function onCustomInvalid(event) {
    var input = event.target;
    if (!input || !input.classList || !input.classList.contains('quantity__input')) return;
    var detail = event.detail || {};
    var result;
    if (detail.reason === 'max' && detail.max) {
      result = { ok: false, reason: 'max', max: detail.max, message: msgMax(detail.max) };
    } else if (detail.reason === 'min' || detail.reason === 'empty') {
      result = { ok: false, reason: detail.reason, message: msgMin() };
    } else {
      result = evaluate(input);
      if (result.ok) result = { ok: false, reason: 'invalid', message: msgInvalid() };
    }
    applyEvaluation(input, result);
  }

  function onCustomValid(event) {
    var input = event.target;
    if (!input || !input.classList || !input.classList.contains('quantity__input')) return;
    var result = evaluate(input);
    applyEvaluation(input, result);
  }

  function onPlusClick(event) {
    var plus = event.target.closest('button[name="plus"], .plus.btn-quantity');
    if (!plus) return;
    var host = plus.closest('quantity-input') || plus.closest('.quantity__container');
    var input = host && host.querySelector('.quantity__input');
    if (!input) return;
    if (input.closest('[data-cart-quantity], #halo-cart-sidebar')) return;
    var max = inventoryMax(input);
    var value = parsePositiveInt(input.value);
    if (Number.isFinite(max) && Number.isFinite(value) && value >= max) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      applyEvaluation(input, {
        ok: false,
        reason: 'max',
        max: max,
        message: msgMax(max)
      });
    }
  }

  function enhance() {
    document.querySelectorAll('.quantity__input').forEach(function (input) {
      if (input.closest('[data-cart-quantity], .cart-item-qty-input, #halo-cart-sidebar')) return;
      input.setAttribute('step', '1');
      input.setAttribute('min', '1');
      input.setAttribute('inputmode', 'numeric');
      input.setAttribute('pattern', '[0-9]*');
      if (!input.dataset.mmLastValid) {
        var v = parsePositiveInt(input.value) || 1;
        input.dataset.mmLastValid = String(v);
        if (parsePositiveInt(input.value)) input.value = String(v);
      }
      ensureErrorEl(input);
      var result = evaluate(input);
      if (result.ok) {
        showError(input, '');
        setAtcBlocked(scopeRoot(input), false);
      }
      updatePlusMinus(input);
    });
  }

  // Capture phase: validate before Ella's blur-normalization race (and before submit)
  document.addEventListener('input', onQtyEvent, true);
  document.addEventListener('change', onQtyEvent, true);
  document.addEventListener('blur', onQtyEvent, true);
  document.addEventListener('pointerdown', blockIfInvalid, true);
  document.addEventListener('click', blockIfInvalid, true);
  document.addEventListener('submit', blockIfInvalid, true);
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    var input = event.target;
    if (!input || !input.classList || !input.classList.contains('quantity__input')) return;
    if (input.closest('[data-cart-quantity], #halo-cart-sidebar')) return;
    var result = evaluate(input);
    if (!result.ok) {
      event.preventDefault();
      event.stopPropagation();
      applyEvaluation(input, result);
    }
  }, true);
  document.addEventListener('click', onPlusClick, true);
  document.addEventListener('mm:qty-invalid', onCustomInvalid);
  document.addEventListener('mm:qty-valid', onCustomValid);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', enhance);
  } else {
    enhance();
  }
  document.addEventListener('shopify:section:load', enhance);
})();
