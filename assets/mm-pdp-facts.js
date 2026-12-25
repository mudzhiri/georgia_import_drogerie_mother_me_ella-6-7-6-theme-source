/**
 * MOTHER & ME — keep PDP facts in sync with the selected Shopify variant.
 * Static facts (title size, type, age) stay unchanged.
 */
(function () {
  if (window.__mmPdpFactsBound) return;
  window.__mmPdpFactsBound = true;

  function picker() {
    return (
      document.querySelector('.halo-productOptions variant-radios') ||
      document.querySelector('.halo-productOptions variant-selects') ||
      document.querySelector('.productView-details variant-radios') ||
      document.querySelector('.productView-details variant-selects') ||
      document.querySelector('variant-radios') ||
      document.querySelector('variant-selects')
    );
  }

  function selectedVariant() {
    var el = picker();
    if (el && el.currentVariant) return el.currentVariant;
    return null;
  }

  function syncFacts() {
    var valueEl = document.querySelector('[data-mm-fact-variant-value]');
    if (!valueEl) return;
    var variant = selectedVariant();
    var title = variant && variant.title ? String(variant.title).trim() : '';
    if (!title || title === 'Default Title') {
      var checked = document.querySelector(
        '.halo-productOptions variant-radios input[type="radio"]:checked, .halo-productOptions variant-selects option:checked'
      );
      title = checked ? String(checked.value || checked.textContent || '').trim() : '';
    }
    if (!title || title === 'Default Title') return;
    if (valueEl.textContent !== title) {
      valueEl.textContent = title;
    }
  }

  function scheduleSync() {
    window.requestAnimationFrame(function () {
      syncFacts();
    });
  }

  function isVariantControl(target) {
    if (!target || !target.closest) return false;
    return Boolean(
      target.closest('variant-radios') ||
        target.closest('variant-selects') ||
        target.closest('.mm-product-variants') ||
        target.closest('[data-mm-sticky-buybar]') ||
        target.name === 'id'
    );
  }

  document.addEventListener('change', function (event) {
    if (isVariantControl(event.target)) scheduleSync();
  });

  document.addEventListener('shopify:section:load', scheduleSync);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleSync);
  } else {
    scheduleSync();
  }
})();
