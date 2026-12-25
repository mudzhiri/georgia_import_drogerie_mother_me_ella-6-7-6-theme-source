/**
 * MOTHER & ME — special-order form
 * Supports multiple products (link OR name per row). Builds contact[body] for inbox.
 */
(function () {
  'use strict';

  var MAX_DEFAULT = 8;

  function trim(value) {
    return (value || '').replace(/^\s+|\s+$/g, '');
  }

  function productTitleTemplate(form) {
    var group = form.querySelector('[data-mm-so-product-group]');
    return (
      (group && group.getAttribute('data-mm-so-product-title-tpl')) ||
      form.getAttribute('data-mm-so-product-title-tpl') ||
      'პროდუქტი __N__'
    );
  }

  function titleFor(form, n) {
    return productTitleTemplate(form)
      .replace(/__N__/g, String(n))
      .replace(/\{\{\s*n\s*\}\}/g, String(n));
  }

  function rows(form) {
    return Array.prototype.slice.call(form.querySelectorAll('[data-mm-so-product-row]'));
  }

  function collectProducts(form) {
    return rows(form)
      .map(function (row, index) {
        return {
          index: index + 1,
          link: trim((row.querySelector('[data-mm-so-product-link]') || {}).value),
          name: trim((row.querySelector('[data-mm-so-product-name]') || {}).value),
          qty: trim((row.querySelector('[data-mm-so-quantity]') || {}).value),
        };
      })
      .filter(function (p) {
        return !!(p.link || p.name);
      });
  }

  function buildBody(form) {
    var products = collectProducts(form);
    var phone = trim((form.querySelector('[data-mm-so-phone]') || {}).value);
    var message = trim((form.querySelector('[data-mm-so-message]') || {}).value);
    var lines = ['Special order request / პროდუქტის მოთხოვნა', ''];

    lines.push('Products (' + products.length + '):');
    products.forEach(function (p) {
      lines.push('');
      lines.push('— Product ' + p.index + ' —');
      if (p.link) lines.push('Link: ' + p.link);
      if (p.name) lines.push('Name: ' + p.name);
      if (p.qty) lines.push('Quantity: ' + p.qty);
    });

    if (phone) {
      lines.push('');
      lines.push('Phone: ' + phone);
    }
    if (message) {
      lines.push('');
      lines.push('Message:');
      lines.push(message);
    }

    lines.push('');
    lines.push('Note: Individual procurement request (not stock checkout).');
    return lines.join('\n');
  }

  function syncPrimaryContactFields(form) {
    var products = collectProducts(form);
    var first = products[0] || { link: '', name: '', qty: '' };
    var firstRow = form.querySelector('[data-mm-so-product-row]');
    if (!firstRow) return;

    var linkInput = firstRow.querySelector('[data-mm-so-product-link]');
    var nameInput = firstRow.querySelector('[data-mm-so-product-name]');
    var qtyInput = firstRow.querySelector('[data-mm-so-quantity]');

    if (linkInput) {
      linkInput.setAttribute('name', 'contact[product_link]');
      if (!trim(linkInput.value) && first.link) linkInput.value = first.link;
    }
    if (nameInput) {
      nameInput.setAttribute('name', 'contact[product_name]');
      if (!trim(nameInput.value) && first.name) nameInput.value = first.name;
    }
    if (qtyInput) {
      qtyInput.setAttribute('name', 'contact[quantity]');
      if (!trim(qtyInput.value) && first.qty) qtyInput.value = first.qty;
    }

    // Extra rows must not spam Shopify contact attributes
    rows(form).forEach(function (row, i) {
      if (i === 0) return;
      row.querySelectorAll('[data-mm-so-product-link], [data-mm-so-product-name], [data-mm-so-quantity]').forEach(function (el) {
        el.removeAttribute('name');
      });
    });
  }

  function setBusy(form, busy) {
    var btn = form.querySelector('[data-mm-so-submit]');
    var label = form.querySelector('[data-mm-so-submit-label]');
    var loading = form.querySelector('[data-mm-so-submit-loading]');
    if (!btn) return;
    btn.setAttribute('aria-busy', busy ? 'true' : 'false');
    btn.disabled = !!busy;
    if (label) label.hidden = !!busy;
    if (loading) loading.hidden = !busy;
  }

  function clearProductError(form) {
    var group = form.querySelector('[data-mm-so-product-group]');
    var alert = form.querySelector('[data-mm-so-client-error]');
    if (group) group.classList.remove('is-invalid');
    if (alert) alert.hidden = true;
    form.querySelectorAll('[data-mm-so-product-link], [data-mm-so-product-name]').forEach(function (el) {
      el.removeAttribute('aria-invalid');
    });
  }

  function showProductError(form) {
    var group = form.querySelector('[data-mm-so-product-group]');
    var alert = form.querySelector('[data-mm-so-client-error]');
    if (group) group.classList.add('is-invalid');
    if (alert) {
      alert.hidden = false;
      try {
        alert.focus();
      } catch (e) {}
    }
    rows(form).forEach(function (row) {
      var link = row.querySelector('[data-mm-so-product-link]');
      var name = row.querySelector('[data-mm-so-product-name]');
      var has = !!(trim((link || {}).value) || trim((name || {}).value));
      if (!has) {
        if (link) link.setAttribute('aria-invalid', 'true');
        if (name) name.setAttribute('aria-invalid', 'true');
      }
    });
  }

  function validateProducts(form) {
    return collectProducts(form).length > 0;
  }

  function maxProducts(form) {
    var group = form.querySelector('[data-mm-so-product-group]');
    var n = group ? parseInt(group.getAttribute('data-mm-so-max-products'), 10) : MAX_DEFAULT;
    return Number.isFinite(n) && n > 0 ? n : MAX_DEFAULT;
  }

  function renumber(form) {
    rows(form).forEach(function (row, i) {
      var title = row.querySelector('[data-mm-so-product-title]');
      if (title) title.textContent = titleFor(form, i + 1);
      var remove = row.querySelector('[data-mm-so-remove]');
      if (remove) remove.hidden = rows(form).length <= 1;
    });

    var addBtn = form.querySelector('[data-mm-so-add]');
    if (addBtn) {
      addBtn.disabled = rows(form).length >= maxProducts(form);
      addBtn.setAttribute('aria-disabled', addBtn.disabled ? 'true' : 'false');
    }
  }

  function addRow(form) {
    if (rows(form).length >= maxProducts(form)) return;
    var tpl = form.querySelector('[data-mm-so-product-template]');
    var list = form.querySelector('[data-mm-so-products]');
    if (!tpl || !list || !tpl.content) return;

    var node = document.importNode(tpl.content, true);
    var row = node.querySelector('[data-mm-so-product-row]');
    if (!row) return;
    list.appendChild(row);
    bindRow(form, row);
    renumber(form);

    var focusEl = row.querySelector('[data-mm-so-product-link]');
    if (focusEl) {
      try {
        focusEl.focus();
      } catch (e) {}
    }
  }

  function removeRow(form, row) {
    if (rows(form).length <= 1) return;
    row.parentNode.removeChild(row);
    renumber(form);
    clearProductError(form);
  }

  function bindRow(form, row) {
    row.querySelectorAll('[data-mm-so-product-link], [data-mm-so-product-name]').forEach(function (el) {
      el.addEventListener('input', function () {
        if (validateProducts(form)) clearProductError(form);
      });
    });
    var remove = row.querySelector('[data-mm-so-remove]');
    if (remove) {
      remove.addEventListener('click', function () {
        removeRow(form, row);
      });
    }
  }

  function sanitizePrefill(value) {
    return String(value || '')
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .replace(/[<>]/g, '')
      .trim()
      .slice(0, 120);
  }

  function prefillFromQuery(form) {
    var nameInput = form.querySelector('[data-mm-so-product-name]');
    if (!nameInput || trim(nameInput.value)) return;
    var params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch (e) {
      return;
    }
    var raw = params.get('q') || params.get('product') || '';
    var clean = sanitizePrefill(raw);
    if (!clean) return;
    nameInput.value = clean;
  }

  function initForm(form) {
    if (!form || form.dataset.mmSoInit === '1') return;
    form.dataset.mmSoInit = '1';

    var body = form.querySelector('[data-mm-so-body]');
    var success = form.querySelector('[data-mm-so-success]');
    var addBtn = form.querySelector('[data-mm-so-add]');

    if (success) {
      try {
        success.focus();
      } catch (e) {}
    }

    rows(form).forEach(function (row) {
      bindRow(form, row);
    });
    prefillFromQuery(form);
    renumber(form);

    if (addBtn) {
      addBtn.addEventListener('click', function () {
        addRow(form);
      });
    }

    form.addEventListener('submit', function (event) {
      clearProductError(form);

      if (!validateProducts(form)) {
        event.preventDefault();
        showProductError(form);
        setBusy(form, false);
        return;
      }

      syncPrimaryContactFields(form);
      if (body) body.value = buildBody(form);
      setBusy(form, true);
    });
  }

  function initAll() {
    document.querySelectorAll('[data-mm-so-form]').forEach(initForm);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll);
  } else {
    initAll();
  }

  document.addEventListener('shopify:section:load', function (event) {
    if (!event || !event.target) return;
    event.target.querySelectorAll('[data-mm-so-form]').forEach(initForm);
  });
})();
