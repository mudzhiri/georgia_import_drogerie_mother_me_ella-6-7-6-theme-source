/**
 * MOTHER & ME — wishlist sharing (MM-020).
 * Shares formatted product text and individual product URLs.
 * Does not share /pages/wishlist, because that page is localStorage-only.
 */
(function () {
  'use strict';

  function nativeShareSupported() {
    return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  }

  function decodeEntities(value) {
    var text = String(value || '');
    if (text.indexOf('&') === -1) return text;
    var area = document.createElement('textarea');
    area.innerHTML = text;
    return area.value;
  }

  function t(key, fallback) {
    var value = window.wishlist && window.wishlist[key];
    var decoded = decodeEntities(value && String(value).trim());
    return decoded || fallback;
  }

  function cleanText(value) {
    return String(value || '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function publicProductUrl(raw) {
    if (!raw) return '';
    try {
      var url = new URL(raw, window.location.origin);
      ['preview_theme_id', 'pb', '_ab', 'view', 'oseid', 'key'].forEach(function (key) {
        url.searchParams.delete(key);
      });
      if (url.pathname.indexOf('/products/') === -1) return '';
      var query = url.searchParams.toString();
      return url.origin + url.pathname + (query ? '?' + query : '');
    } catch (e) {
      return '';
    }
  }

  function priceFromCard(card) {
    var node =
      card.querySelector('.price__sale .price__last .price-item') ||
      card.querySelector('.price__regular .price__last .price-item') ||
      card.querySelector('.price-item--sale') ||
      card.querySelector('.price-item--regular') ||
      card.querySelector('.price-item');
    return cleanText(node && node.textContent);
  }

  function titleFromCard(card) {
    var titled = card.querySelector('[data-product-title]');
    return cleanText(
      (titled && (titled.getAttribute('data-product-title') || titled.textContent)) || ''
    );
  }

  function urlFromCard(card) {
    var linked = card.querySelector('[data-product-url]');
    return publicProductUrl(linked && linked.getAttribute('data-product-url'));
  }

  function storedHandles() {
    try {
      var raw = JSON.parse(localStorage.getItem('wishlistItem') || '[]');
      if (!Array.isArray(raw)) return [];
      var out = [];
      var seen = {};
      raw.forEach(function (item) {
        var handle = typeof item === 'string' ? item : item && item.handle;
        handle = String(handle || '').trim();
        if (!handle || seen[handle]) return;
        seen[handle] = true;
        out.push(handle);
      });
      return out;
    } catch (e) {
      return [];
    }
  }

  function collectItems() {
    var handles = storedHandles();
    var cards = Array.prototype.slice.call(
      document.querySelectorAll('[data-wishlist-container] .product, [data-wishlist-added]')
    );
    var byHandle = {};
    cards.forEach(function (card) {
      var product = card.classList && card.classList.contains('product') ? card : card.closest('.product') || card;
      var handle =
        product.getAttribute('data-product-handle') ||
        (product.querySelector('[data-wishlist-handle]') &&
          product.querySelector('[data-wishlist-handle]').getAttribute('data-wishlist-handle')) ||
        '';
      handle = String(handle || '').trim();
      if (!handle || byHandle[handle]) return;
      var title = titleFromCard(product);
      var url = urlFromCard(product);
      var price = priceFromCard(product);
      if (!title || !url) return;
      byHandle[handle] = { handle: handle, title: title, price: price, url: url };
    });

    var items = [];
    var order = handles.length ? handles : Object.keys(byHandle);
    order.forEach(function (handle) {
      if (byHandle[handle]) items.push(byHandle[handle]);
    });
    return items;
  }

  function formatPayload(items) {
    var subject = t('share_subject', 'ჩემი სურვილების სია — MOTHER & ME');
    var priceLabel = t('price_label', 'ფასი');
    var linkLabel = t('link_label', 'ბმული');
    var lines = [subject, ''];
    items.forEach(function (item) {
      lines.push(item.title);
      if (item.price) lines.push(priceLabel + ': ' + item.price);
      lines.push(linkLabel + ': ' + item.url);
      lines.push('');
    });
    return {
      subject: subject,
      text: lines.join('\n').replace(/\n+$/, '\n'),
      items: items
    };
  }

  function mailtoHref(payload) {
    return (
      'mailto:?subject=' +
      encodeURIComponent(payload.subject) +
      '&body=' +
      encodeURIComponent(payload.text)
    );
  }

  function statusRegion() {
    return document.querySelector('[data-mm-wishlist-status]');
  }

  function announce(message) {
    var region = statusRegion();
    if (!region || !message) return;
    region.textContent = '';
    region.textContent = message;
  }

  function setDisabled(disabled) {
    document.querySelectorAll('[data-mm-wishlist-share-native], [data-mm-wishlist-copy]').forEach(function (btn) {
      btn.disabled = !!disabled;
    });
    var mail = document.querySelector('[data-wishlist-share]');
    if (!mail) return;
    if (disabled) {
      mail.setAttribute('aria-disabled', 'true');
      mail.setAttribute('tabindex', '-1');
      mail.removeAttribute('href');
    } else {
      mail.removeAttribute('aria-disabled');
      mail.removeAttribute('tabindex');
    }
  }

  function update() {
    var footer = document.querySelector('[data-wishlist-footer]');
    var nativeBtn = document.querySelector('[data-mm-wishlist-share-native]');
    var payload = formatPayload(collectItems());
    var empty = payload.items.length === 0;

    if (nativeBtn) {
      if (nativeShareSupported()) nativeBtn.removeAttribute('hidden');
      else nativeBtn.setAttribute('hidden', '');
    }

    if (footer) {
      footer.style.display = empty ? 'none' : '';
    }

    setDisabled(empty);

    var mail = document.querySelector('[data-wishlist-share]');
    if (mail && !empty) {
      mail.setAttribute('href', mailtoHref(payload));
    }

    return payload;
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () {
        return copyTextFallback(text);
      });
    }
    return copyTextFallback(text);
  }

  function copyTextFallback(text) {
    return new Promise(function (resolve, reject) {
      try {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.setAttribute('aria-hidden', 'true');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        var ok = document.execCommand('copy');
        area.remove();
        if (ok) resolve();
        else reject(new Error('copy-failed'));
      } catch (err) {
        reject(err);
      }
    });
  }

  function onNativeShare(event) {
    event.preventDefault();
    var payload = update();
    if (!payload.items.length || !nativeShareSupported()) return;
    navigator.share({ title: payload.subject, text: payload.text }).catch(function (err) {
      if (err && err.name === 'AbortError') return;
      copyText(payload.text)
        .then(function () {
          announce(t('share_copied', 'სურვილების სია დაკოპირდა.'));
        })
        .catch(function () {});
    });
  }

  function onCopy(event) {
    event.preventDefault();
    var btn = event.currentTarget;
    var payload = update();
    if (!payload.items.length) return;
    copyText(payload.text)
      .then(function () {
        announce(t('share_copied', 'სურვილების სია დაკოპირდა.'));
        btn.setAttribute('aria-label', t('share_copied', 'სურვილების სია დაკოპირდა.'));
        window.setTimeout(function () {
          btn.setAttribute('aria-label', t('share_copy', 'სურვილების სიის კოპირება'));
        }, 1800);
      })
      .catch(function () {
        /* Denied or unavailable clipboard: do not announce success. */
      });
  }

  function bind() {
    var nativeBtn = document.querySelector('[data-mm-wishlist-share-native]');
    var copyBtn = document.querySelector('[data-mm-wishlist-copy]');
    if (nativeBtn && !nativeBtn.getAttribute('data-mm-share-bound')) {
      nativeBtn.setAttribute('data-mm-share-bound', 'true');
      nativeBtn.setAttribute('aria-label', t('share_native', 'გაზიარება'));
      nativeBtn.addEventListener('click', onNativeShare);
    }
    if (copyBtn && !copyBtn.getAttribute('data-mm-share-bound')) {
      copyBtn.setAttribute('data-mm-share-bound', 'true');
      copyBtn.setAttribute('aria-label', t('share_copy', 'სურვილების სიის კოპირება'));
      copyBtn.addEventListener('click', onCopy);
    }
    var mail = document.querySelector('[data-wishlist-share]');
    if (mail) {
      mail.setAttribute('aria-label', t('share_email', 'ელფოსტით გაზიარება'));
    }
  }

  function init() {
    if (!document.querySelector('[data-section-type="wishlist"], [data-wishlist-container]')) return;
    bind();
    update();
    document.addEventListener('updatewishlistmail', update);
    document.addEventListener('updatepagination', update);
    document.addEventListener('addwishlistitem', update);
    var host = document.querySelector('[data-wishlist-container]');
    if (host && window.MutationObserver) {
      var observer = new MutationObserver(function () {
        update();
      });
      observer.observe(host, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.mmWishlistShare = {
    update: update,
    collectItems: collectItems,
    formatPayload: formatPayload
  };
})();
