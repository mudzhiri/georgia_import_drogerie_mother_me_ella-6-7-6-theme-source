/**
 * MOTHER & ME — keep cart/drawer shipping copy in sync with shippable subtotal.
 * Threshold 200 GEL / rate 6 GEL; excludes non-shippable lines.
 * Drawer usually re-renders via Liquid; this covers cart-page partial updates
 * and any path that fires cart-update without full HTML replace.
 */
(function () {
  'use strict';

  function money(cents) {
    if (window.Shopify && typeof Shopify.formatMoney === 'function') {
      const format =
        (window.theme && theme.money_format) ||
        (window.moneyFormat) ||
        '{{amount}} ₾';
      return Shopify.formatMoney(cents, format);
    }
    return (Number(cents) / 100).toFixed(2) + ' ₾';
  }

  function shippableSubtotal(cart) {
    if (!cart || !Array.isArray(cart.items)) return 0;
    return cart.items.reduce((sum, item) => {
      if (item && item.requires_shipping) {
        return sum + Number(item.final_line_price || item.line_price || 0);
      }
      return sum;
    }, 0);
  }

  function fill(template, remainingMoney) {
    if (!template) return '';
    return String(template).split('[[remaining]]').join(remainingMoney);
  }

  function apply(cart) {
    const cfg = window.mmShippingCopy;
    if (!cfg || !cart) return;

    const subtotal = shippableSubtotal(cart);
    const threshold = Number(cfg.threshold) || 20000;
    const isFree = subtotal > 0 && subtotal >= threshold;
    const remaining = Math.max(0, threshold - subtotal);
    const remainingMoney = money(remaining);

    document.querySelectorAll('[data-mm-shipping-note]').forEach((el) => {
      if (subtotal === 0) {
        el.textContent = cfg.noteDigital || '';
      } else if (isFree) {
        el.textContent = cfg.noteFree || '';
      } else {
        el.textContent = fill(cfg.noteBelow, remainingMoney);
      }
    });

    document.querySelectorAll('[data-mm-shipping-info]').forEach((root) => {
      const tbilisi = root.querySelector('[data-mm-shipping-tbilisi]');
      let hint = root.querySelector('[data-mm-shipping-hint]');
      root.setAttribute('data-mm-shippable-subtotal', String(subtotal));
      root.setAttribute('data-mm-tbilisi-free', isFree ? 'true' : 'false');

      if (!tbilisi) return;

      if (subtotal === 0) {
        tbilisi.textContent = cfg.unknown || '';
        if (hint) hint.remove();
        return;
      }

      if (isFree) {
        tbilisi.textContent = cfg.infoFree || '';
        if (!hint) {
          hint = document.createElement('span');
          hint.className = 'mm-cart-shipping-info__hint';
          hint.setAttribute('data-mm-shipping-hint', '');
          root.appendChild(hint);
        }
        hint.textContent = cfg.regionalHint || '';
      } else {
        tbilisi.textContent = cfg.infoPaid || '';
        if (!hint) {
          hint = document.createElement('span');
          hint.className = 'mm-cart-shipping-info__hint';
          hint.setAttribute('data-mm-shipping-hint', '');
          root.appendChild(hint);
        }
        hint.textContent = fill(cfg.remainingHtml, remainingMoney);
      }
    });

    document.querySelectorAll('[data-mm-cart-cost-note]').forEach((root) => {
      root.setAttribute('data-mm-shippable-subtotal', String(subtotal));
      root.setAttribute('data-mm-tbilisi-free', isFree ? 'true' : 'false');
    });
  }

  function refreshFromCartApi() {
    if (!window.Shopify || typeof Shopify.getCart !== 'function') return;
    Shopify.getCart(function (cart) {
      apply(cart);
    });
  }

  document.addEventListener('cart-update', function (event) {
    if (event && event.detail && event.detail.items) {
      apply(event.detail);
      return;
    }
    refreshFromCartApi();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', refreshFromCartApi);
  } else {
    refreshFromCartApi();
  }

  window.mmCartShippingCopy = { apply: apply, refresh: refreshFromCartApi };
})();
