/**
 * MOTHER & ME — MM-012 PDP quantity validation (integer-only) + ATC guard.
 * Works with Ella's quantity-input / variants.js; does not change inventory policy.
 */
(function () {
  'use strict';

  var MSG =
    (window.mmProductQuantityI18n && window.mmProductQuantityI18n.invalid) ||
    'გთხოვთ, მიუთითოთ მთელი დადებითი რაოდენობა.';

  function isIntegerString(raw) {
    return /^\d+$/.test(String(raw || '').trim());
  }

  function parsePositiveInt(raw) {
    if (!isIntegerString(raw)) return NaN;
    var n = parseInt(String(raw).trim(), 10);
    return Number.isFinite(n) && n >= 1 ? n : NaN;
  }

  function scopeRoot(el) {
    return (
      el.closest('.productView, .product-details, [data-product-container], main') || document
    );
  }

  function qtyInputsIn(scope) {
    return Array.prototype.slice.call(
      scope.querySelectorAll(
        'quantity-input .quantity__input, .quantity__group .quantity__input, .productView-quantity .quantity__input'
      )
    );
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
    input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), errId].filter(Boolean).join(' ').trim());
    return p;
  }

  function showError(input, show) {
    var err = ensureErrorEl(input);
    if (!err) return;
    if (show) {
      err.textContent = MSG;
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.classList.add('is-mm-qty-invalid');
    } else {
      err.textContent = '';
      err.hidden = true;
      input.removeAttribute('aria-invalid');
      input.classList.remove('is-mm-qty-invalid');
    }
  }

  function syncAll(scope, value) {
    qtyInputsIn(scope).forEach(function (inp) {
      if (String(inp.value) !== String(value)) {
        inp.value = String(value);
      }
      inp.dataset.mmLastValid = String(value);
      if (!inp.getAttribute('step')) inp.setAttribute('step', '1');
      if (!inp.getAttribute('min')) inp.setAttribute('min', '1');
      if (!inp.getAttribute('inputmode')) inp.setAttribute('inputmode', 'numeric');
    });
  }

  function setAtcEnabled(scope, enabled) {
    var buttons = scope.querySelectorAll(
      '#product-add-to-cart, [data-btn-addtocart], [data-mm-sticky-atc], form[data-type="add-to-cart-form"] [name="add"]'
    );
    buttons.forEach(function (btn) {
      if (!enabled) {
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

  function validateInput(input, opts) {
    opts = opts || {};
    var raw = String(input.value ?? '').trim();
    var ok = isIntegerString(raw) && parsePositiveInt(raw) >= 1;
    // Reject scientific notation / leading zeros weirdness already covered by /^\d+$/
    if (ok && raw.length > 1 && raw.charAt(0) === '0') {
      ok = false;
    }
    if (!ok) {
      showError(input, true);
      setAtcEnabled(scopeRoot(input), false);
      if (opts.restore) {
        var last = parsePositiveInt(input.dataset.mmLastValid || '1') || 1;
        input.value = String(last);
        syncAll(scopeRoot(input), last);
        // Keep error visible briefly so customer sees why it was restored
        window.setTimeout(function () {
          showError(input, false);
          setAtcEnabled(scopeRoot(input), true);
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }, opts.restoreDelay || 0);
      }
      return false;
    }
    var value = parsePositiveInt(raw);
    // Inventory max only when a real positive max is published (never treat 0 as max)
    var maxAttr = input.getAttribute('max');
    var inv = parseInt(input.dataset.inventoryQuantity, 10);
    var max = NaN;
    if (maxAttr != null && maxAttr !== '' && Number(maxAttr) > 0) max = parseInt(maxAttr, 10);
    else if (Number.isFinite(inv) && inv > 0) max = inv;
    if (Number.isFinite(max) && value > max) {
      value = max;
      input.value = String(value);
    }
    showError(input, false);
    syncAll(scopeRoot(input), value);
    setAtcEnabled(scopeRoot(input), true);
    return true;
  }

  function onQtyEvent(event) {
    var input = event.target;
    if (!input || !input.classList || !input.classList.contains('quantity__input')) return;
    if (input.closest('[data-cart-quantity], .cart-item-qty-input, #halo-cart-sidebar')) return;

    if (event.type === 'input') {
      var raw = String(input.value ?? '');
      if (raw === '') {
        showError(input, true);
        setAtcEnabled(scopeRoot(input), false);
        return;
      }
      if (!isIntegerString(raw)) {
        showError(input, true);
        setAtcEnabled(scopeRoot(input), false);
        return;
      }
      showError(input, false);
      setAtcEnabled(scopeRoot(input), true);
      return;
    }

    if (event.type === 'change' || event.type === 'blur') {
      validateInput(input, { restore: true, restoreDelay: event.type === 'blur' ? 50 : 0 });
    }
  }

  function blockInvalidAtc(event) {
    var btn = event.target.closest(
      '#product-add-to-cart, [data-btn-addtocart], [data-mm-sticky-atc], form[data-type="add-to-cart-form"] [name="add"]'
    );
    if (!btn) return;
    var scope = scopeRoot(btn);
    var inputs = qtyInputsIn(scope);
    if (!inputs.length) return;
    var primary = inputs[0];
    if (!validateInput(primary, { restore: true })) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      showError(primary, true);
      primary.focus();
      return false;
    }
    // Ensure submitted value is the validated integer
    var v = parsePositiveInt(primary.value);
    syncAll(scope, v);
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
        input.value = String(v);
      }
      ensureErrorEl(input);
    });
  }

  document.addEventListener('input', onQtyEvent, true);
  document.addEventListener('change', onQtyEvent, true);
  document.addEventListener('blur', onQtyEvent, true);
  document.addEventListener('click', blockInvalidAtc, true);
  document.addEventListener('mm:qty-invalid', function (e) {
    if (e.target && e.target.classList && e.target.classList.contains('quantity__input')) {
      showError(e.target, true);
      window.setTimeout(function () {
        showError(e.target, false);
        setAtcEnabled(scopeRoot(e.target), true);
      }, 2200);
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', enhance);
  } else {
    enhance();
  }
  document.addEventListener('shopify:section:load', enhance);
})();
