#!/usr/bin/env node
/**
 * MOT-007 fly-to-cart acceptance tests.
 *
 *   MM_MODE=mock  (default) recorded storefront pages + stateful cart API double.
 *                 No cart request reaches Shopify.
 *   MM_MODE=live  real storefront and cart, one isolated browser context per test.
 *   MM_INJECT=0   use the assets the store serves (preview / production check).
 *   MM_PREVIEW=id preview theme id.   MM_ONLY=A04,A14 run selected groups.
 *
 * HTTP 429 stops the run at once (exit 3) and prints Retry-After. No retries,
 * no user agent override.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORE = process.env.MM_STORE || 'https://motherandme.ge';
const HOST = new URL(STORE).host;
const CHROME = process.env.MM_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const EVIDENCE = process.env.MM_EVIDENCE || '/tmp/mot007-evidence';
const FIXTURES = process.env.MM_FIXTURES || '/tmp/mot007-fixtures';
const MOCK = (process.env.MM_MODE || 'mock') === 'mock';
const INJECT = process.env.MM_INJECT !== '0';
const PREVIEW = process.env.MM_PREVIEW || '';
const ONLY = (process.env.MM_ONLY || '').split(',').filter(Boolean);
const PDP = process.env.MM_PDP || '/products/balea-gesichtswasser-pflegend-200-ml';
const QTY_PDP = process.env.MM_QTY_PDP || '/products/babylove-waschbalsam-kopf-bis-fu-ultra-sensitive-500-ml'; // stock >= 3
// Only product with variants; no product in the store has variant-specific images.
const VARIANT_PDP = process.env.MM_VARIANT_PDP || '/products/mother-me-geschenkgutschein';
const PAUSE = MOCK ? 0 : Number(process.env.MM_PAUSE_MS || 10000); // live pacing before each page load
const WIDTHS = [320, 360, 390, 430, 670, 768, 820, 1024, 1440, 1920];

function loadPuppeteer() {
  for (const id of ['puppeteer-core', '/tmp/mot007-npm/node_modules/puppeteer-core', '/tmp/mot001-npm/node_modules/puppeteer-core']) {
    try { return require(id); } catch {}
  }
  throw new Error('puppeteer-core not found');
}
const puppeteer = loadPuppeteer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const NAMES = ['mm-fly-to-cart.js', 'mm-fly-to-cart.css', 'mm-product-card.js', 'mm-inventory.js', 'theme.js'];
const LOCAL = INJECT ? Object.fromEntries(NAMES.map((n) => [n, read('assets/' + n)])) : {};

const results = [];
const http = {};
const jsErrors = { base: new Set(), feature: new Set() };
let rateLimited = null;

function record(id, ok, expected, actual) {
  results.push({ id, status: ok ? 'PASS' : 'FAIL', expected, actual });
  console.log(`${id}: ${ok ? 'PASS' : 'FAIL'} | expected ${expected} | actual ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`);
}

/* ---------- cart double ---------- */
function newCart() {
  const items = new Map();
  return {
    add(id, qty) { items.set(id, (items.get(id) || 0) + qty); return this.line(id); },
    line(id) {
      const q = items.get(id);
      return { id: Number(id), variant_id: Number(id), product_id: 0, key: id + ':mock', quantity: q, title: 'mock', product_title: 'mock', handle: 'mock', price: 100, line_price: 100 * q, final_price: 100, final_line_price: 100 * q, properties: {}, url: '/products/mock', image: '' };
    },
    json() {
      const list = [...items.keys()].map((id) => this.line(id));
      const n = list.reduce((a, i) => a + i.quantity, 0);
      return { token: 'mock', note: null, attributes: {}, item_count: n, items: list, total_price: n * 100, original_total_price: n * 100, items_subtotal_price: n * 100, total_discount: 0, requires_shipping: true, currency: 'GEL', cart_level_discount_applications: [] };
    },
    clear() { items.clear(); },
  };
}
function parseAdd(body) {
  const field = (name) => {
    const m = new RegExp('name="' + name + '"\\r?\\n\\r?\\n([^\\r\\n]*)').exec(body);
    if (m) return m[1];
    if (/^\s*\{/.test(body)) { const j = JSON.parse(body); return (j.items ? j.items[0] : j)[name]; }
    return new URLSearchParams(body).get(name);
  };
  return { id: String(field('id')), qty: parseInt(field('quantity') || '1', 10) || 1 };
}

/* ---------- page setup ---------- */
const cacheKey = (url) => path.join(FIXTURES, crypto.createHash('sha1').update(url).digest('hex'));

async function open(browser, { pathname = '/', width = 1440, height = 900, reduced = false, base = false, add, context } = {}) {
  const ctx = context || (await browser.createBrowserContext());
  const page = await ctx.newPage();
  const cart = ctx.mmCart || (ctx.mmCart = newCart());
  const state = { page, ctx, base, adds: [], images: [], errors: [] };
  page.on('pageerror', (e) => {
    const msg = String(e.message || e);
    state.errors.push(msg);
    jsErrors[base ? 'base' : 'feature'].add(msg);
  });
  await page.setViewport({ width, height, isMobile: width <= 1024, hasTouch: width <= 1024 });
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  await page.setCacheEnabled(true);

  page.on('request', async (req) => {
    try {
      const url = new URL(req.url());
      const name = url.pathname.split('/').pop();
      const own = url.host === HOST;
      if (req.resourceType() === 'image') state.images.push(req.url());
      if (!base && INJECT && LOCAL[name] !== undefined) {
        return await req.respond({ status: 200, contentType: name.endsWith('.css') ? 'text/css' : 'application/javascript', body: LOCAL[name] });
      }
      if (own && /^\/cart\/add(\.js)?$/.test(url.pathname) && req.method() === 'POST') {
        const body = req.postData() || (await req.fetchPostData().catch(() => '')) || '';
        const entry = { ...parseAdd(body), status: 0 };
        const n = state.adds.push(entry);
        const plan = (add && (await add(n, entry))) || {};
        if (plan.wait) await plan.wait;
        if (plan.abort) { entry.status = 'network'; return await req.abort('failed'); }
        if (plan.status) { entry.status = plan.status; return await req.respond({ status: plan.status, contentType: 'application/json', body: JSON.stringify(plan.body) }); }
        if (!MOCK) return await req.continue();
        entry.status = 200;
        return await req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(cart.add(entry.id, entry.qty)) });
      }
      if (MOCK) {
        if (own && url.pathname === '/cart.js') return await req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(cart.json()) });
        if (own && url.pathname === '/cart/clear.js') { cart.clear(); return await req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(cart.json()) }); }
        if (own && req.method() !== 'GET') return await req.respond({ status: 200, contentType: 'application/json', body: '{}' });
        if (!own && !/cdn\.shopify|fonts\.|shopifycloud/.test(url.host)) return await req.respond({ status: 204, body: '' });
        const file = cacheKey(req.url());
        if (fs.existsSync(file + '.json')) {
          const meta = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
          let body = fs.readFileSync(file);
          if (!base && INJECT && req.resourceType() === 'document') {
            // Same position as layout/theme.liquid.
            const html = body.toString('utf8');
            body = html.includes('mm-fly-to-cart.js') ? html : html.replace(/<script[^>]+mm-product-card\.js[^>]*><\/script>/, (m) => m + '<link rel="stylesheet" href="/mm-fly-to-cart.css"><script src="/mm-fly-to-cart.js" defer></script>');
          }
          return await req.respond({ status: meta.status, contentType: meta.type, body });
        }
      }
      await req.continue();
    } catch (e) {
      if (!/already handled|Target closed|Session closed|Invalid InterceptionId/i.test(String(e))) console.error('intercept', String(e).slice(0, 160));
    }
  });
  page.on('response', async (res) => {
    try {
      const url = new URL(res.url());
      if (url.host !== HOST || res.fromCache()) return;
      http[res.status()] = (http[res.status()] || 0) + 1;
      if (res.status() === 429 && !rateLimited) rateLimited = { url: url.pathname, retryAfter: res.headers()['retry-after'] || null };
      if (/^\/cart\/add/.test(url.pathname)) { const e = state.adds.find((x) => !x.status); if (e) e.status = res.status(); }
    } catch {}
  });
  if (MOCK) page.on('response', async (res) => {
    try {
      const file = cacheKey(res.url());
      const p = new URL(res.url());
      if (res.request().method() !== 'GET' || res.status() !== 200 || fs.existsSync(file + '.json')) return;
      if (LOCAL[p.pathname.split('/').pop()] && !base && INJECT) return;
      if (/^\/cart(\.js|\/)/.test(p.pathname)) return;
      const body = await res.buffer();
      fs.writeFileSync(file, body);
      fs.writeFileSync(file + '.json', JSON.stringify({ url: res.url(), status: 200, type: res.headers()['content-type'] || '' }));
    } catch {}
  });

  // Observes only. Never wraps fetch, XHR, Shopify.addItem or the theme hooks.
  await page.evaluateOnNewDocument(() => {
    window.__flights = [];
    window.__pulses = 0;
    window.__max = 0;
    const z = (el) => (el ? parseInt(getComputedStyle(el).zIndex, 10) || 0 : 0);
    new MutationObserver((muts) => muts.forEach((m) => {
      m.addedNodes.forEach((n) => {
        if (!n.classList || !n.classList.contains('mm-fly-to-cart-flyer')) return;
        const r0 = n.getBoundingClientRect();
        const f = { src: n.src.split('?')[0], loaded: n.naturalWidth > 0, target: n.dataset.mmFlyTarget, focusable: n.hasAttribute('tabindex') || n.tabIndex >= 0, id: n.id, hidden: !!n.closest('[aria-hidden="true"]'), pe: getComputedStyle(n).pointerEvents, start: null, miss: null, minTop: 9999, scale: null, ms: 0, frames: 0, overOverlay: false, overflow: false };
        window.__flights.push(f);
        window.__max = Math.max(window.__max, document.querySelectorAll('.mm-fly-to-cart-flyer').length);
        const t0 = performance.now();
        const tick = () => {
          if (!n.isConnected) return;
          const r = n.getBoundingClientRect();
          if (!f.start) f.start = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), inView: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth };
          const t = window.mmFlyToCart.findTarget();
          if (t && r.width) {
            const q = t.getBoundingClientRect();
            f.miss = Math.round(Math.hypot(r.left + r.width / 2 - q.left - q.width / 2, r.top + r.height / 2 - q.top - q.height / 2));
          }
          f.minTop = Math.min(f.minTop, Math.round(r.top));
          f.scale = +(r.width / (r0.width || 1)).toFixed(2);
          f.ms = Math.round(performance.now() - t0);
          f.frames += 1;
          if (document.documentElement.scrollWidth > innerWidth + 1) f.overflow = true;
          if (/cart-sidebar-show|menu_open|mm-search-open/.test(document.body.className)) {
            const lz = z(document.querySelector('.mm-fly-to-cart-layer'));
            const oz = Math.min(...['.background-overlay', '#halo-cart-sidebar'].map((s) => z(document.querySelector(s)) || 9999));
            if (lz >= oz) f.overOverlay = `layer ${lz} >= overlay ${oz}`;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    })).observe(document, { childList: true, subtree: true });
    // Pulse = rendered scale of the visible cart icon rises above 1.03 (independent of how it is animated).
    window.__peak = 1;
    let up = false;
    const pulse = () => {
      const t = window.mmFlyToCart && document.body && window.mmFlyToCart.findTarget();
      const m = t && /^matrix\(([^,]+)/.exec(getComputedStyle(t).transform);
      const k = m ? parseFloat(m[1]) : 1;
      if (k > 1.03 && !up) window.__pulses += 1;
      up = k > 1.03 || (up && k > 1.005);
      window.__peak = Math.max(window.__peak, +k.toFixed(3));
      requestAnimationFrame(pulse);
    };
    requestAnimationFrame(pulse);
  });

  await go(state, pathname);
  return state;
}

async function go(s, pathname) {
  const url = new URL(pathname, STORE);
  if (PREVIEW) url.searchParams.set('preview_theme_id', PREVIEW);
  await sleep(PAUSE);
  await s.page.goto(url.href, { waitUntil: 'load', timeout: 45000 });
  await s.page.waitForFunction(() => window.jQuery && window.Shopify && window.mmInventory, { timeout: 15000 });
  if (INJECT && MOCK && !s.base && !(await s.page.evaluate(() => !!window.mmFlyToCart))) {
    // First visit was recorded from the network without the script tag: load it again from the recording.
    if (s.retried === pathname) throw new Error('fly script missing on ' + pathname);
    s.retried = pathname; await sleep(500); s.images.length = 0; return go(s, pathname);
  }
  if (INJECT && !MOCK && !s.base && !(await s.page.evaluate(() => !!window.mmFlyToCart))) {
    await s.page.addStyleTag({ content: LOCAL['mm-fly-to-cart.css'] });
    await s.page.addScriptTag({ content: LOCAL['mm-fly-to-cart.js'] });
  }
  await sleep(600);
  if (rateLimited) throw new Error('RATE_LIMITED');
}

const snap = (s) => s.page.evaluate(async () => {
  const cart = await (await fetch('/cart.js', { credentials: 'same-origin' })).json();
  return {
    count: cart.item_count,
    lines: cart.items.map((i) => ({ id: String(i.variant_id), qty: i.quantity })),
    badges: [...document.querySelectorAll('[data-cart-count]')].map((e) => e.textContent.trim()),
    flights: window.__flights, pulses: window.__pulses, peak: window.__peak, max: window.__max,
    left: document.querySelectorAll('.mm-fly-to-cart-flyer, [data-mm-fly-layer], .mm-fly-to-cart-arrive').length,
  };
});

const CARD = '[data-mm-add-to-cart]';
// Marks visible, enabled card buttons as t0, t1 … and returns card image + variant.
// The header pins 20-30 ms after a scroll jump; wait so the click happens on a settled page.
const mark = async (s, n = 1, scope = 'body') => {
  const cards = await s.page.evaluate((sel, n, scope) => {
  document.querySelectorAll('[data-t]').forEach((e) => e.removeAttribute('data-t'));
  const root = document.querySelector(scope);
  if (!root) return [];
  const list = [...root.querySelectorAll(sel)].filter((b) => !b.disabled && b.getBoundingClientRect().width > 8);
  const seen = new Set();
  const pick = list.filter((b) => { const id = b.form.querySelector('[name=id]').value; if (seen.has(id)) return false; seen.add(id); return true; }).slice(0, n);
  if (pick[0]) pick[0].scrollIntoView({ block: 'center', behavior: 'instant' });
  return pick.map((b, i) => {
    b.setAttribute('data-t', 't' + i);
    const card = b.closest('[data-mm-product-card], .mm-product-card, .product-item, article');
    const img = card && (card.querySelector('img.mm-card-media__layer.is-active') || card.querySelector('.mm-card-media img, .card-media img, img'));
    return { id: b.form.querySelector('[name=id]').value, src: img ? (img.currentSrc || img.src).split('?')[0] : '' };
  });
}, CARD, n, scope);
  await sleep(300);
  return cards;
};
const click = (s, i = 0) => s.page.evaluate((i) => document.querySelector('[data-t="t' + i + '"]').click(), i);
const until = (s, fn, timeout = 9000, ...a) => s.page.waitForFunction(fn, { timeout, polling: 'raf' }, ...a).then(() => true, () => false);
const flown = (s, n = 1) => until(s, (n) => window.__flights.length >= n, 9000, n);
const landed = (s) => until(s, () => !document.querySelector('.mm-fly-to-cart-flyer, .mm-fly-to-cart-arrive'), 3000);
async function answered(s, n = 1) { for (let i = 0; i < 90 && s.adds.filter((a) => a.status).length < n; i += 1) await sleep(100); return s.adds.filter((a) => a.status).length >= n; }
async function done(s) {
  if (!MOCK) await s.page.evaluate(() => fetch('/cart/clear.js', { method: 'POST', credentials: 'same-origin' })).catch(() => {});
  await s.ctx.close();
}
const shownImage = (s) => s.page.evaluate(() => {
  const opaque = (e) => { for (; e; e = e.parentElement) if (+getComputedStyle(e).opacity < 0.5) return false; return true; };
  const v = [...document.querySelectorAll('.mm-product-gallery img')].find((i) => { const r = i.getBoundingClientRect(); const y = Math.min(innerHeight - 5, Math.max(5, r.top + r.height / 2)); return r.width > 90 && r.height > 90 && opaque(i) && document.elementsFromPoint(r.left + r.width / 2, y).includes(i); });
  return v ? (v.currentSrc || v.src).split('?')[0] : '';
});
const short = (c, s) => ({ adds: s.adds, count: c.count, lines: c.lines, flights: c.flights.length, pulses: c.pulses, peak: c.peak, left: c.left });

const groups = {
  async A01(b) {
    const s = await open(b);
    const before = await snap(s);
    const [m] = await mark(s); await sleep(500);
    const imgRect = () => s.page.evaluate(() => { const i = document.querySelector('[data-t]').closest('article, .product-item').querySelector('img'); const r = i.getBoundingClientRect(); return [r.left, r.top + scrollY, r.width, getComputedStyle(i).opacity].map(String).join(); });
    const r1 = await imgRect();
    await s.page.screenshot({ path: `${EVIDENCE}/a01-before.png` });
    const imgCount = s.images.length;
    await click(s); await flown(s); await landed(s); await sleep(700);
    const c = await snap(s); const f = c.flights[0] || {};
    await s.page.screenshot({ path: `${EVIDENCE}/a01-after.png` });
    const extra = s.images.slice(imgCount).filter((u) => f.src && u.startsWith(f.src));
    record('A01', s.adds.length === 1 && c.flights.length === 1 && c.pulses === 1 && c.count - before.count === 1 && c.left === 0, '1 request, 1 flight, pulse, +1, no leftovers', short(c, s));
    record('A05-CARD', f.src === m.src && f.loaded && s.adds[0].id === m.id && (await imgRect()) === r1 && extra.length === 0, 'own card image, original unmoved, no extra image request', { flyer: f.src, card: m.src, extraRequests: extra.length });
    record('A07', c.badges.length > 0 && c.badges.every((x) => x === String(c.count)), 'all badges = cart item_count', { badges: c.badges, count: c.count });
    record('A17', f.target === 'header' && f.miss <= 8 && f.minTop >= 0 && f.scale <= 0.3, 'header, miss <= 8px, never above screen', f);
    record('DECORATIVE', !f.focusable && !f.id && f.hidden && f.pe === 'none', 'not focusable, no id, aria-hidden, no pointer events', { focusable: f.focusable, id: f.id, hidden: f.hidden, pe: f.pe });
    await done(s);
  },
  async A02(b) {
    for (const [id, pathname] of [['A02', '/collections/all'], ['SEARCH', '/search?q=baby&type=product']]) {
      const s = await open(b, { pathname });
      const [m] = await mark(s); if (!m) { record(id, false, 'card with add-to-cart', 'none found'); await done(s); continue; }
      await sleep(400); await click(s); await flown(s); await landed(s); await sleep(500);
      const c = await snap(s);
      record(id, s.adds.length === 1 && c.count === 1 && c.flights.length === 1 && c.flights[0].src === m.src && c.left === 0, '1 request, own image, 1 flight', short(c, s));
      await done(s);
    }
  },
  async A03(b) {
    const s = await open(b, { pathname: PDP });
    const src = await shownImage(s);
    await s.page.evaluate(() => document.getElementById('product-add-to-cart').click());
    await flown(s); await landed(s);
    const opened = await until(s, () => document.body.classList.contains('cart-sidebar-show'));
    const c = await snap(s); const f = c.flights[0] || {};
    record('A03', s.adds.length === 1 && c.count === 1 && c.flights.length === 1 && !!src && f.src === src && c.left === 0, '1 request, gallery image, 1 flight', { ...short(c, s), flyer: f.src, gallery: src });
    await sleep(500);
    await s.page.evaluate(() => document.querySelector('#halo-cart-sidebar .halo-sidebar-close').click());
    const closed = await until(s, () => !document.body.classList.contains('cart-sidebar-show'), 3000);
    record('A18', opened && closed && !f.overOverlay, 'drawer opens + closes, flight never above overlay', { opened, closed, overOverlay: f.overOverlay || false });
    await done(s);
  },
  async A04(b) {
    const s = await open(b, { pathname: PDP, width: 390, height: 844 });
    await s.page.evaluate(() => { const r = document.getElementById('product-add-to-cart').getBoundingClientRect(); window.scrollTo({ top: scrollY + r.bottom + 200, behavior: 'instant' }); });
    const bar = await until(s, () => { const x = document.querySelector('[data-mm-sticky-buybar]'); return x && !x.hidden && x.classList.contains('is-visible'); }, 5000);
    await sleep(500);
    await s.page.screenshot({ path: `${EVIDENCE}/a04-before.png` });
    await s.page.evaluate(() => document.querySelector('[data-mm-sticky-atc]').click());
    await flown(s); await landed(s); await sleep(400);
    const c = await snap(s); const f = c.flights[0] || {};
    record('A04', bar && s.adds.length === 1 && c.count === 1 && c.flights.length === 1 && !!f.start && f.start.inView, 'sticky bar visible, 1 request, flight starts on screen', { bar, ...short(c, s), start: f.start });
    await done(s);
  },
  async A05(b) {
    let s = await open(b, { pathname: VARIANT_PDP });
    const main = () => shownImage(s);
    const first = await main();
    const id1 = await s.page.evaluate(() => document.getElementById('product-add-to-cart').form.querySelector('[name=id]').value);
    await s.page.evaluate(() => { const r = [...document.querySelectorAll('variant-radios input[type=radio], .product-form__radio')].filter((x) => !x.checked && !x.disabled); if (r.length) r[r.length - 1].click(); });
    await sleep(1800);
    const second = await main();
    const id2 = await s.page.evaluate(() => document.getElementById('product-add-to-cart').form.querySelector('[name=id]').value);
    await s.page.evaluate(() => document.getElementById('product-add-to-cart').click());
    await flown(s); await landed(s);
    let c = await snap(s); let f = c.flights[0] || {};
    record('A05-VARIANT', id1 !== id2 && s.adds[0] && s.adds[0].id === id2 && !!second && f.src === second, 'selected variant id + displayed image', { id1, id2, added: s.adds, first, displayed: second, flyer: f.src });
    await done(s);
    s = await open(b, { pathname: PDP });
    const one = await main();
    const thumbs = await s.page.evaluate(() => { const t = [...document.querySelectorAll('.mm-product-gallery .productView-thumbnail')].filter((x) => x.getBoundingClientRect().width > 8); if (t[1]) (t[1].querySelector('a, button, img') || t[1]).click(); return t.length; });
    await sleep(1500);
    const two = await main();
    await s.page.evaluate(() => document.getElementById('product-add-to-cart').click());
    await flown(s); await landed(s);
    c = await snap(s); f = c.flights[0] || {};
    record('A05-GALLERY', thumbs > 1 && !!two && one !== two && f.src === two, 'image currently shown in gallery', { thumbs, first: one, displayed: two, flyer: f.src });
    await done(s);
  },
  async A06(b) {
    for (const [id, pathname] of [['A06-CARD', '/'], ['A06-PDP', PDP]]) {
      let release; const wait = new Promise((r) => { release = r; });
      const s = await open(b, { pathname, add: () => ({ wait }) });
      if (pathname === '/') { await mark(s); await click(s); } else await s.page.evaluate(() => document.getElementById('product-add-to-cart').click());
      for (let i = 0; i < 60 && !s.adds.length; i += 1) await sleep(50);
      await sleep(1500);
      const early = await s.page.evaluate(() => window.__flights.length + window.__pulses);
      release(); await flown(s);
      const after = await s.page.evaluate(() => window.__flights.length);
      record(id, s.adds.length === 1 && early === 0 && after === 1, '0 flights while request pending 1.5s, 1 after 200', { early, after });
      await sleep(900); await done(s);
    }
  },
  async A08(b) {
    const s = await open(b, { pathname: QTY_PDP });
    await s.page.evaluate(() => { const q = [...document.querySelectorAll('.productView [name=quantity]')].find((x) => x.getBoundingClientRect().width > 8); q.value = '3'; q.dispatchEvent(new Event('input', { bubbles: true })); q.dispatchEvent(new Event('change', { bubbles: true })); });
    await sleep(500);
    await s.page.evaluate(() => document.getElementById('product-add-to-cart').click());
    await flown(s); await sleep(1300);
    const c = await snap(s);
    record('A08', s.adds.length === 1 && c.lines.length === 1 && c.lines[0].qty === 3 && c.flights.length === 1, '1 request, qty 3, 1 flight', short(c, s));
    await done(s);
  },
  async A09(b) {
    const s = await open(b);
    await mark(s);
    await s.page.evaluate(() => { document.querySelector('[data-t]').form.querySelector('[name=quantity]').value = '99999'; });
    await click(s); await sleep(200);
    await until(s, () => !document.querySelector('[data-t]').classList.contains('is-loading'));
    await sleep(1500);
    const c = await snap(s);
    const msg = await s.page.evaluate(() => { const e = document.querySelector('[data-t]').closest('.mm-card-atc').querySelector('[data-mm-card-error]'); return !!e && !e.hidden && e.textContent.trim().length > 0; });
    record('A09', s.adds.length === 0 && c.count === 0 && c.flights.length === 0 && c.pulses === 0 && msg, '0 requests, 0 flights, 0 pulses, error shown', { ...short(c, s), errorShown: msg });
    await done(s);
  },
  async A10(b) {
    const fail = { status: 422, body: { status: 422, message: 'Cart Error', description: 'Test 422' } };
    for (const [id, pathname, plan] of [['A10-CARD', '/', fail], ['A10-PDP', PDP, fail], ['A11-CARD', '/', { abort: true }], ['A11-PDP', PDP, { abort: true }]]) {
      const s = await open(b, { pathname, add: () => plan });
      if (pathname === '/') { await mark(s); await click(s); } else await s.page.evaluate(() => document.getElementById('product-add-to-cart').click());
      const got = await answered(s); await sleep(1800);
      const c = await snap(s);
      const busy = await s.page.evaluate(() => { const x = document.querySelector('[data-t]') || document.getElementById('product-add-to-cart'); return x.classList.contains('is-loading') || x.disabled; });
      record(id, got && c.count === 0 && c.flights.length === 0 && c.pulses === 0 && !busy, 'failure answered, 0 flights, 0 pulses, button usable', { ...short(c, s), busy });
      await done(s);
    }
  },
  async A12(b) {
    let s = await open(b);
    let m = await mark(s, 2); await sleep(400); await click(s, 0); await click(s, 1); await flown(s, 2); await landed(s); await sleep(900);
    let c = await snap(s);
    record('A12-TWO', m.length === 2 && s.adds.length === 2 && c.lines.length === 2 && c.lines.every((l) => l.qty === 1) && c.flights.length === 2 && m.every((x) => c.flights.some((f) => f.src === x.src)) && c.badges.every((x) => x === '2') && c.left === 0, '2 products x1, 2 matching images, badge 2', { ...short(c, s), badges: c.badges });
    await done(s);
    // Same check with an existing cart: without one, Shopify answers parallel first adds with separate carts.
    s = await open(b);
    m = await mark(s, 3); await sleep(400); await click(s, 2); await flown(s, 1); await landed(s); await sleep(900);
    await click(s, 0); await click(s, 1); await flown(s, 3); await landed(s); await sleep(900);
    c = await snap(s);
    record('A12-TWO-CART', m.length === 3 && s.adds.length === 3 && c.lines.length === 3 && c.lines.every((l) => l.qty === 1) && c.flights.length === 3 && m.every((x) => c.flights.some((f) => f.src === x.src)) && c.badges.every((x) => x === '3') && c.left === 0, 'existing cart + 2 fast products x1, matching images, badge 3', { ...short(c, s), badges: c.badges });
    await done(s);
    s = await open(b);
    await mark(s); await s.page.evaluate(() => { const x = document.querySelector('[data-t]'); x.click(); x.click(); x.click(); });
    await flown(s); await landed(s); await sleep(700); c = await snap(s);
    record('A12-DOUBLE', s.adds.length === 1 && c.count === 1 && c.flights.length === 1, 'triple click = 1 request, qty 1, 1 flight', short(c, s));
    await done(s);
    if (MOCK) {
      let release; const wait = new Promise((r) => { release = r; });
      s = await open(b, { add: () => ({ wait }) });
      m = await mark(s, 5); await sleep(400); for (let i = 0; i < m.length; i += 1) await click(s, i);
      for (let i = 0; i < 80 && s.adds.length < m.length; i += 1) await sleep(50);
      release(); await flown(s); await sleep(1800); c = await snap(s);
      record('A12-LOAD', m.length === 5 && c.count === 5 && c.max <= 3 && c.left === 0, '5 adds all kept, max 3 parallel flights', { count: c.count, max: c.max, flights: c.flights.length, left: c.left });
      await done(s);
    }
  },
  async A13(b) {
    // Starts with an existing cart: the first adds of a new cart are sent one after the other (mm-inventory.js).
    let release; const wait = new Promise((r) => { release = r; });
    const s = await open(b, { add: (n) => (n === 2 ? { wait } : {}) });
    const m = await mark(s, 3); await sleep(400); await click(s, 2); await flown(s, 1); await landed(s); await sleep(900);
    await click(s, 0);
    for (let i = 0; i < 80 && s.adds.length < 2; i += 1) await sleep(50);
    await click(s, 1); await flown(s, 2); await sleep(300); release(); await flown(s, 3); await landed(s); await sleep(900);
    const c = await snap(s); const order = c.flights.map((f) => f.src);
    record('A13', m.length === 3 && order.length === 3 && order[1] === m[1].src && order[2] === m[0].src && c.lines.length === 3 && c.lines.every((l) => l.qty === 1) && c.count === 3 && c.badges.every((x) => x === '3'), 'existing cart, second product answers first: flights in response order with own images, count 3', { order, cards: m.map((x) => x.src), count: c.count, badges: c.badges });
    await done(s);
  },
  async A14(b) {
    for (const kind of ['MISSING', 'BROKEN']) {
      const s = await open(b);
      await mark(s);
      await s.page.evaluate((kind) => document.querySelector('[data-t]').closest('article, .product-item').querySelectorAll('img').forEach((i) => { i.removeAttribute('srcset'); i.style.minWidth = '100px'; i.style.minHeight = '100px'; if (kind === 'MISSING') i.removeAttribute('src'); else i.src = 'data:image/png;base64,AAAA'; }), kind);
      await sleep(400); await click(s); await answered(s); await sleep(1500);
      const c = await snap(s);
      record('A14-' + kind, s.adds.length === 1 && c.count === 1 && c.flights.length === 0, 'cart +1, no broken clone', short(c, s));
      await done(s);
    }
  },
  async 'A14-PDP'(b) {
    const s = await open(b, { pathname: PDP });
    await s.page.evaluate(() => document.querySelectorAll('.mm-product-gallery img').forEach((i) => { i.removeAttribute('srcset'); i.style.cssText += ';width:200px!important;height:200px!important'; i.src = 'data:image/png;base64,AAAA'; }));
    await sleep(500); await s.page.evaluate(() => document.getElementById('product-add-to-cart').click()); await answered(s); await sleep(1500);
    const c = await snap(s);
    record('A14-PDP-BROKEN', s.adds.length === 1 && c.count === 1 && c.flights.length === 0, 'cart +1, no broken clone', short(c, s));
    await done(s);
  },
  // An overlay the shopper opens while the request is pending: no flight may appear over it.
  async 'A18-OVER'(b) {
    for (const [kind, sel, cls] of [['MENU', '[data-mm-toolbar="menu"], .mobileMenu-toggle', 'menu_open'], ['SEARCH', '[data-mm-toolbar="search"], [data-mm-search-open], .header-mobile .header__search a, .header-mobile [data-search-open]', 'mm-search-open']]) {
      let release; const wait = new Promise((r) => { release = r; });
      const s = await open(b, { width: 390, height: 844, add: () => ({ wait }) });
      await mark(s); await sleep(400); await click(s);
      for (let i = 0; i < 80 && !s.adds.length; i += 1) await sleep(50);
      await s.page.evaluate((sel) => { const x = [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 8); if (x) x.click(); }, sel);
      const opened = await until(s, (cls) => document.body.classList.contains(cls), 3000, cls);
      await sleep(400); release(); await answered(s); await sleep(1500);
      const c = await snap(s);
      record('A18-' + kind, opened && c.count === 1 && c.flights.length === 0 && c.pulses === 0, `${cls} opened while pending: cart +1, 0 flights`, { opened, ...short(c, s) });
      await done(s);
    }
  },
  async A15(b) {
    const s = await open(b);
    await s.page.addStyleTag({ content: '.header__icon--cart,.cart-icon-bubble,#cart-icon-bubble,.mm-toolbar-cart{visibility:hidden!important}' });
    await mark(s); await click(s); await answered(s); await sleep(1500);
    const c = await snap(s);
    record('A15', s.adds.length === 1 && c.count === 1 && c.flights.length === 0 && c.pulses === 0, 'cart +1, 0 flights', short(c, s));
    await done(s);
  },
  async A16(b) {
    const bad = []; const seen = {}; const over = [];
    for (const width of WIDTHS) {
      const s = await open(b, { width, height: width < 768 ? 844 : 900 });
      await mark(s); await sleep(500);
      await click(s); await flown(s);
      if (width === 390) { await s.page.screenshot({ path: `${EVIDENCE}/a16-mobile-flight.png` }); }
      await landed(s);
      const c = await snap(s); const f = c.flights[0] || {};
      const want = width <= 1024 ? 'toolbar' : 'header';
      seen[width] = `${f.target}/${f.miss}px`;
      if (c.flights.length !== 1 || f.target !== want || f.miss > 8 || c.left) bad.push(width);
      if (f.overflow || (await s.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))) over.push(width);
      await done(s);
    }
    record('A16', !bad.length, 'toolbar <= 1024px, header above, miss <= 8px', { seen, bad });
    record('A23', !over.length, 'no horizontal overflow at 10 widths, also in flight', over.length ? over : WIDTHS.join('/'));
  },
  async A19(b) {
    const acts = {
      RESIZE: (s) => s.page.setViewport({ width: 1280, height: 800 }),
      SCROLL: (s) => s.page.evaluate(() => window.scrollBy({ top: 600, behavior: 'instant' })),
      ORIENTATION: (s) => s.page.evaluate(() => window.dispatchEvent(new Event('orientationchange'))),
      SECTION: (s) => s.page.evaluate(() => document.dispatchEvent(new CustomEvent('shopify:section:load', { bubbles: true }))),
    };
    for (const [k, act] of Object.entries(acts)) {
      const s = await open(b);
      await mark(s); await sleep(400);
      // Freeze the flight so the trigger is guaranteed to hit it mid-air.
      await s.page.evaluate(() => new MutationObserver(() => { const n = document.querySelector('.mm-fly-to-cart-flyer'); if (n) n.getAnimations().forEach((a) => a.pause()); }).observe(document.body, { childList: true, subtree: true }));
      await click(s);
      const mid = await s.page.waitForFunction(() => !!document.querySelector('.mm-fly-to-cart-flyer'), { timeout: 9000, polling: 'raf' }).then(() => true, () => false);
      const t = Date.now(); await act(s);
      await until(s, () => !document.querySelector('.mm-fly-to-cart-flyer, [data-mm-fly-layer]'), 1500);
      const c = await snap(s); await sleep(900); const late = await snap(s);
      record('A19-' + k, mid && c.left === 0 && late.pulses === 0 && late.left === 0, 'flight in air, removed, no late pulse', { mid, left: c.left, latePulses: late.pulses, ms: Date.now() - t });
      await done(s);
    }
    const s = await open(b);
    await mark(s); await sleep(300); await click(s); const mid = await flown(s);
    await go(s, '/collections/all'); await s.page.goBack({ waitUntil: 'load' }); await sleep(500);
    const left = await s.page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer, [data-mm-fly-layer]').length);
    record('A19-NAV', mid && left === 0, 'no leftovers after navigation and back', { mid, left });
    await done(s);
  },
  async A20(b) {
    const s = await open(b, { reduced: true });
    await mark(s); await click(s); await answered(s); await sleep(1500);
    const c = await snap(s);
    record('A20', s.adds.length === 1 && c.count === 1 && c.flights.length === 0 && c.pulses === 0 && c.badges.every((x) => x === '1'), 'cart +1, badge 1, 0 flights, 0 pulses', { ...short(c, s), badges: c.badges });
    await done(s);
  },
  async A21(b) {
    const run = async (base) => {
      const s = await open(b, { base });
      await mark(s); await sleep(300);
      await s.page.evaluate(() => { window.__live = []; document.querySelectorAll('[aria-live],[role=alert],[role=status]').forEach((e) => new MutationObserver(() => window.__live.push(e.textContent.trim())).observe(e, { childList: true, characterData: true, subtree: true })); document.querySelector('[data-t]').focus(); });
      await s.page.keyboard.press('Enter'); await answered(s); await sleep(2600);
      const r = await s.page.evaluate(() => { const x = document.querySelector('[data-t]'); return { focusKept: document.activeElement === x, label: x.getAttribute('aria-label'), text: x.textContent.trim(), live: window.__live }; });
      await s.page.keyboard.press('Tab');
      r.next = await s.page.evaluate(() => document.activeElement.className || document.activeElement.tagName);
      r.adds = s.adds.length; await done(s); return r;
    };
    const feature = await run(false);
    if (!INJECT) return record('A21', feature.adds === 1, 'Enter adds once', feature);
    const base = await run(true);
    record('A21', feature.adds === 1 && JSON.stringify(base) === JSON.stringify(feature), 'Enter adds once; focus, label, announcements, tab order = before MOT-007', { base, feature });
  },
  async COVERAGE(b) {
    let s = await open(b);
    await s.page.evaluate(() => { const h = document.querySelector('.mm-card-wishlist[data-wishlist-handle]'); h.scrollIntoView({ block: 'center' }); h.click(); });
    await sleep(900); await go(s, '/pages/wishlist'); await until(s, () => !!document.querySelector('main [data-mm-add-to-cart]'), 8000);
    let [m] = await mark(s, 1, 'main');
    if (m) { await sleep(700); await click(s); await flown(s); await landed(s); }
    let c = await snap(s);
    record('WISHLIST', !!m && c.count === 1 && c.flights.length === 1 && c.flights[0].src === m.src, '1 add, own image', { card: m, ...short(c, s) });
    await done(s);
    s = await open(b, { pathname: PDP }); await go(s, QTY_PDP); await go(s, PDP); // the gift card has no direct add-to-cart
    await s.page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } });
    await until(s, () => { const r = document.querySelector('[id^=recently-viewed-products-list]'); return r && r.querySelector('[data-mm-add-to-cart]'); }, 9000);
    const roots = await s.page.evaluate(() => {
      const out = {};
      document.querySelectorAll('main [data-mm-add-to-cart]').forEach((x) => { const sec = x.closest('.shopify-section, section'); const key = /recent/i.test(sec.outerHTML.slice(0, 1500)) ? 'RECENT' : 'RELATED'; if (!out[key]) { sec.setAttribute('data-root', key); out[key] = true; } });
      return Object.keys(out);
    });
    for (const key of ['RELATED', 'RECENT']) {
      if (!roots.includes(key)) { record(key, false, 'section with add-to-cart', 'not rendered on ' + PDP); continue; }
      const n = (await snap(s)).flights.length; [m] = await mark(s, 1, `[data-root=${key}]`);
      await sleep(700); await click(s); await flown(s, n + 1); await landed(s); await sleep(500); c = await snap(s);
      record(key, c.flights.length === n + 1 && c.flights[n].src === m.src, '1 flight, own image', { card: m.src, flyer: (c.flights[n] || {}).src, adds: s.adds.length });
    }
    await done(s);
  },
  // MOT-001/002/003: every computed style of header, bottom nav and icons, before vs after MOT-007.
  async A24(b) {
    if (!INJECT) return;
    const read = async (base, width) => {
      const s = await open(b, { base, width, height: 844 });
      await s.page.evaluate(() => window.scrollTo(0, 400)); await sleep(700);
      const r = await s.page.evaluate(() => {
        const list = document.querySelectorAll('.section-header-mobile, .section-header-mobile *, .section-header-navigation, .section-header-navigation *, .halo-sticky-toolbar-mobile, .halo-sticky-toolbar-mobile *');
        return [...list].map((e) => { const c = getComputedStyle(e); return e.tagName + '|' + (e.getAttribute('aria-current') || '') + '|' + [...c].sort().map((p) => p + ':' + c.getPropertyValue(p)).join(';'); });
      });
      await done(s); return r;
    };
    for (const width of [390, 1440]) {
      const a = await read(true, width); const f = await read(false, width);
      const diff = a.filter((x, i) => x !== f[i]).length + Math.abs(a.length - f.length);
      const props = {}; a.forEach((x, i) => { const p = x.split(';'); const q = (f[i] || '').split(';'); p.forEach((v, k) => { if (v !== q[k]) { const n = v.slice(0, 90) + ' -> ' + String(q[k]).slice(0, 90); props[n] = (props[n] || 0) + 1; } }); });
      record('A24-CSS-' + width, a.length > 20 && diff === 0, 'header/nav/icon styles identical to dev', { elements: a.length, different: diff, props: Object.entries(props).slice(0, 8) });
    }
  },
  async A22(b) {
    if (INJECT) for (const p of ['/', '/collections/all', '/search?q=baby&type=product', PDP, '/pages/wishlist']) { const s = await open(b, { pathname: p, base: true }); await sleep(500); await done(s); }
    const extra = [...jsErrors.feature].filter((e) => !jsErrors.base.has(e) && !(!INJECT && e === '$ is not defined'));
    record('A22', !extra.length, 'no JS error that dev does not already have', { new: extra, preExisting: [...jsErrors.base] });
  },
};

fs.mkdirSync(EVIDENCE, { recursive: true });
fs.mkdirSync(FIXTURES, { recursive: true });
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
browser.process().once('exit', (c, sig) => { if (!closing) console.log(`BROWSER EXITED code=${c} signal=${sig} at ${new Date().toISOString()}`); });
let closing = false;
let code = 0;
try {
  for (const [name, fn] of Object.entries(groups)) {
    if (ONLY.length && !ONLY.includes(name)) continue;
    try { await fn(browser); } catch (e) {
      if (rateLimited) throw e;
      record(name, false, 'group completes', 'ERROR ' + String(e.message || e).slice(0, 300));
    }
    if (rateLimited) throw new Error('RATE_LIMITED');
    if (!MOCK) await sleep(3000);
  }
} catch (e) {
  code = rateLimited ? 3 : 1;
  console.log(rateLimited ? `STOPPED: HTTP 429 on ${rateLimited.url}, Retry-After: ${rateLimited.retryAfter || 'not sent'}` : String(e.stack || e));
} finally {
  closing = true;
  await browser.close();
}
const fails = results.filter((r) => r.status === 'FAIL').length;
console.log(`SUMMARY mode=${MOCK ? 'mock' : 'live'} inject=${INJECT} pass=${results.length - fails} fail=${fails} http=${JSON.stringify(http)}`);
fs.writeFileSync(`${EVIDENCE}/results-${MOCK ? 'mock' : INJECT ? 'live' : PREVIEW ? 'preview' : 'production'}.json`, JSON.stringify({ results, http, rateLimited }, null, 2));
process.exit(code || (fails ? 1 : 0));
