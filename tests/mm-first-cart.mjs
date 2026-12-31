#!/usr/bin/env node
/**
 * Parallel adds in a session without a cart. A local server keeps one cart per
 * cookie and issues a new cart to every add without a cookie, like Shopify.
 * No request leaves this machine.   MM_INVENTORY_JS=<file> tests another version.
 *
 * FC01–FC08 remain. KO01 covers timeout, unknown outcome and late answers.
 * KO02 covers bounded reconcile and locked recovery after an unknown result.
 * KO03 covers unambiguous 4xx rejections versus unknown or partial outcomes.
 * KO04 covers shared Fetch/jQuery mutation classification and reconciliation.
 * KO05 covers atomic first-cart lock, rate-limit deadline and bounded bodies.
 */
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const CHROME = process.env.MM_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const INVENTORY = path.resolve(ROOT, process.env.MM_INVENTORY_JS || 'assets/mm-inventory.js');
let puppeteer;
for (const id of ['puppeteer-core', '/tmp/mot007-npm/node_modules/puppeteer-core']) {
  try { puppeteer = require(id); break; } catch (e) { /* next */ }
}
if (!puppeteer) throw new Error('puppeteer-core not found');

let carts, log, seq, plan, active, peak, cookies, gets;
const reset = (p = {}) => { carts = new Map(); log = []; seq = 0; plan = p; active = 0; peak = 0; cookies = []; gets = 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieOf = (req) => (/(?:^|;\s*)cart=([^;]+)/.exec(req.headers.cookie || '') || [])[1];
const cartJson = (id) => { const items = [...(carts.get(id) || new Map())].map(([v, q]) => ({ variant_id: Number(v), quantity: q })); return { items, item_count: items.reduce((n, i) => n + i.quantity, 0) }; };
const linesOf = (id) => cartJson(id).items.map((i) => i.variant_id + 'x' + i.quantity).sort();

const server = http.createServer(async (req, res) => {
  const send = (status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><body>' +
      '<button data-mm-add-to-cart data-t="0"></button>' +
      '<script src="/vendor.js"></script><script src="/inventory.js"></script></body>');
  }
  if (req.url === '/vendor.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(ROOT, 'assets/vendor.js')));
  }
  if (req.url === '/inventory.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    return res.end(fs.readFileSync(INVENTORY));
  }
  if (req.url === '/cart.js') {
    gets += 1;
    const g = plan.cart || {};
    const armed = !g.afterAdd || log.length >= 1;
    if (armed && g.hang) return;
    if (armed && g.ms) await sleep(g.ms);
    if (armed && g.status) return send(g.status, { error: 'cart' });
    if (armed && g.emptyWithoutCookie && !cookieOf(req)) return send(200, { items: [], item_count: 0 });
    return send(200, cartJson(cookieOf(req)));
  }
  if (req.url !== '/cart/add.js') { res.writeHead(404); return res.end(); }
  let raw = ''; for await (const c of req) raw += c;
  const id = (/name="id"\r\n\r\n(\d+)/.exec(raw) || /(?:^|&)id=(\d+)/.exec(raw) || [])[1];
  const n = log.push(id); const p = (plan.add && plan.add(n, id)) || {};
  cookies.push({ n, id, sent: cookieOf(req) || null });
  active += 1; peak = Math.max(peak, active);
  if (p.hang) return;
  await sleep(p.ms || 200);
  active -= 1;
  if (p.apply) {
    const cart = cookieOf(req) || 'c' + (seq += 1);
    if (!carts.has(cart)) carts.set(cart, new Map());
    carts.get(cart).set(id, (carts.get(cart).get(id) || 0) + (p.qty == null ? 1 : p.qty));
    cookies[cookies.length - 1].issued = cart;
  }
  if (p.abort) { req.socket.destroy(); return; }
  if (p.status) {
    const headers = {};
    if (p.apply && !p.dropCookie && cookies[cookies.length - 1].issued) {
      headers['Set-Cookie'] = `cart=${cookies[cookies.length - 1].issued}; path=/`;
    }
    if (p.retryAfter != null) headers['Retry-After'] = String(p.retryAfter);
    if (p.hangBody) {
      res.writeHead(p.status, { 'Content-Type': 'application/json', ...headers });
      res.write('{');
      return;
    }
    const body = p.bare ? (p.rawBody ? p.rawBody : {}) : { status: p.status, message: 'Cart Error', description: p.description || 'x' };
    if (typeof body === 'string') {
      res.writeHead(p.status, { 'Content-Type': 'application/json', ...headers });
      return res.end(body);
    }
    return send(p.status, body, headers);
  }
  const cart = cookieOf(req) || 'c' + (seq += 1);
  if (!carts.has(cart)) carts.set(cart, new Map());
  if (!p.apply) carts.get(cart).set(id, (carts.get(cart).get(id) || 0) + 1);
  cookies[cookies.length - 1].issued = cart;
  if (p.hangBody) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': `cart=${cart}; path=/` });
    res.write('{');
    return;
  }
  send(200, { variant_id: Number(id), id: Number(id), quantity: 1 }, { 'Set-Cookie': `cart=${cart}; path=/` });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
let failed = 0;
const ONLY = (process.env.MM_ONLY || '').split(',').filter(Boolean);
const results = [];

function pass(name, ok, actual) {
  if (!ok) failed += 1;
  results.push({ name, ok });
  console.log(`${name}: ${ok ? 'PASS' : 'FAIL'} ${JSON.stringify(actual)}`);
}

async function withPage(fn) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(45000);
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.evaluateOnNewDocument(() => {
    window.__ko05rej = [];
    window.addEventListener('unhandledrejection', (e) => window.__ko05rej.push(String(e.reason || e)));
  });
  await page.goto(url, { waitUntil: 'load' });
  try { return await fn(page, errors); }
  finally { await ctx.close(); }
}

const addFetch = (page, list) => page.evaluate((list) => Promise.all(list.map((id) => {
  const body = new FormData(); body.append('id', String(id)); body.append('quantity', '1');
  return fetch('/cart/add.js', { method: 'POST', body }).then(async (r) => {
    const retryAfter = r.headers.get('Retry-After');
    let data = {};
    try {
      data = await Promise.race([
        r.json(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('body-timeout')), 1500))
      ]);
    } catch (e) { data = {}; }
    return { status: r.status, message: data.description || data.message || '', retryAfter };
  });
})), list);

const addJquery = (page, list) => page.evaluate((list) => Promise.all(list.map((id) => new Promise((resolve) => {
  window.jQuery.ajax({
    type: 'POST', url: '/cart/add.js', data: 'quantity=1&id=' + id, dataType: 'json',
    success: () => resolve({ status: 200, message: '' }),
    error: (x) => resolve({ status: x.status, message: (x.responseJSON && (x.responseJSON.description || x.responseJSON.message)) || '' })
  });
}))), list);

async function test(name, { p, seed, ids, via = 'fetch', expect, after }) {
  if (ONLY.length && !ONLY.some((id) => name.includes(id))) return;
  reset(p);
  await withPage(async (page, errors) => {
    const add = via === 'jquery' ? addJquery : addFetch;
    if (seed) { await add(page, [seed]); peak = 0; }
    const t = Date.now();
    const replies = await add(page, ids);
    const ms = Date.now() - t;
    if (plan.cart) plan.cart = {};
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    const actual = {
      status: replies.map((r) => r.status),
      messages: replies.map((r) => r.message),
      retryAfter: replies.map((r) => r.retryAfter || null),
      lines: cart.items.map((i) => i.variant_id + 'x' + i.quantity).sort(),
      requests: log.length, peak, carts: carts.size, ms, errors, cookies, gets
    };
    let extra = true;
    if (after) extra = await after({ page, actual, add });
    const ok = extra && !errors.length && Object.entries(expect).every(([k, v]) => (typeof v === 'function' ? v(actual[k], actual) : JSON.stringify(actual[k]) === JSON.stringify(v)));
    pass(name, ok, actual);
  });
}

await test('FC01 two products, no cart', { ids: [1, 2], expect: { status: [200, 200], lines: ['1x1', '2x1'], requests: 2, carts: 1 } });
await test('FC02 five products, no cart', { ids: [1, 2, 3, 4, 5], expect: { lines: ['1x1', '2x1', '3x1', '4x1', '5x1'], requests: 5, carts: 1 } });
await test('FC03 jQuery adds, no cart', { via: 'jquery', ids: [1, 2], expect: { status: [200, 200], lines: ['1x1', '2x1'], requests: 2, carts: 1 } });
await test('FC04 existing cart stays parallel', { seed: 9, ids: [1, 2, 3], expect: { lines: ['1x1', '2x1', '3x1', '9x1'], requests: 4, peak: 3, carts: 1 } });
// Shopify 422 can mean a partial add. Empty cart.js is not proof the add failed.
await test('FC05 first add 422, later adds stay locked without cart proof', { p: { add: (n) => (n === 1 ? { status: 422 } : {}) }, ids: [1, 2, 3], expect: { status: [422, 422, 422], requests: 1, carts: 0 } });
// HTTP 500 can follow a mutation. The next add must not start a second cart.
await test('FC06 stalled first add 11 s then 500', { p: { add: (n) => (n === 1 ? { ms: 11000, status: 500 } : {}) }, ids: [1, 2], expect: { status: (s) => s[0] === 500 && s[1] === 422, requests: 1, carts: 0, ms: (v) => v >= 11000 && v < 20000 } });
await test('FC07 same product twice', { ids: [1, 1], expect: { status: [200, 200], lines: ['1x2'], requests: 2, carts: 1 } });
await test('FC08 single add, no delay', { ids: [1], expect: { lines: ['1x1'], requests: 1, ms: (v) => v < 1000 } });

await test('KO01-A01 first add then second add', {
  ids: [1],
  expect: { status: [200], lines: ['1x1'], requests: 1, carts: 1 },
  after: async ({ page, add }) => {
    const second = await add(page, [2]);
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return second[0].status === 200 && cart.items.length === 2 && carts.size === 1;
  }
});
await test('KO01-A02 first add 422 is not treated as mutation-free', { p: { add: (n) => (n === 1 ? { status: 422 } : {}) }, ids: [1, 2], expect: { status: [422, 422], requests: 1, carts: 0 } });
await test('KO01-A03 first add 11 s then 200, second waits', {
  p: { add: (n) => (n === 1 ? { ms: 11000 } : {}) },
  ids: [1, 2],
  expect: { status: [200, 200], lines: ['1x1', '2x1'], requests: 2, peak: 1, carts: 1, ms: (v) => v >= 11000 && v < 16000 }
});
await test('KO01-A04 first add timeout then HTTP 500', {
  p: { add: (n) => (n === 1 ? { ms: 11000, status: 500 } : {}) },
  ids: [1, 2],
  expect: { status: (s) => s[0] === 500 && s[1] === 422, requests: 1, carts: 0 }
});
await test('KO01-A05 first add hangs, UI is released', {
  p: { add: (n) => (n === 1 ? { hang: true } : {}) },
  ids: [1, 2],
  expect: {
    status: [422, 422],
    requests: 1,
    carts: 0,
    ms: (v) => v >= 19000 && v < 26000,
    messages: (msgs) => msgs.every((m) => String(m).indexOf('კალათ') !== -1)
  }
});
await test('KO01-A06 network abort, no blind retry', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}) },
  ids: [1, 2],
  expect: {
    status: [422, 422],
    requests: (n, actual) => n >= 1 && actual.cookies.every((c) => String(c.id) === '1'),
    lines: []
  }
});
await test('KO01-A07 five fast adds, fresh session', { ids: [1, 2, 3, 4, 5], expect: { lines: ['1x1', '2x1', '3x1', '4x1', '5x1'], requests: 5, carts: 1 } });
await test('KO01-A08 fetch and jQuery together', {
  ids: [1, 2],
  expect: { carts: 1, requests: 2, lines: ['1x1', '2x1'] },
  after: async ({ page }) => {
    reset();
    await page.goto(url, { waitUntil: 'load' });
    const mixed = await page.evaluate(() => Promise.all([
      fetch('/cart/add.js', { method: 'POST', body: (() => { const b = new FormData(); b.append('id', '1'); b.append('quantity', '1'); return b; })() }).then((r) => r.status),
      new Promise((resolve) => window.jQuery.ajax({ type: 'POST', url: '/cart/add.js', data: 'quantity=1&id=2', dataType: 'json', success: () => resolve(200), error: (x) => resolve(x.status) }))
    ]));
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return mixed[0] === 200 && mixed[1] === 200 && cart.items.length === 2 && carts.size === 1;
  }
});
await test('KO01-A09 late success does not double quantity', {
  p: { add: (n) => (n === 1 ? { ms: 21000 } : {}) },
  ids: [1, 2],
  expect: { requests: 1, status: [422, 422] },
  after: async ({ page }) => {
    await sleep(2500);
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return cart.items.length === 1 && Number(cart.items[0].variant_id) === 1 && cart.items[0].quantity === 1 && log.length === 1 && carts.size === 1;
  }
});
await test('KO01-A10 late answer does not open a second cart', {
  p: { add: (n) => (n === 1 ? { ms: 21000 } : {}) },
  ids: [1, 2],
  expect: { requests: 1, peak: 1 },
  after: async ({ page, add }) => {
    await sleep(2500);
    const mid = { requests: log.length, carts: carts.size };
    const retry = await add(page, [2]);
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return mid.requests === 1 && mid.carts === 1 && retry[0].status === 200 && carts.size === 1 && cart.items.length === 2;
  }
});
await test('KO01-A11 existing cart stays parallel', { seed: 9, ids: [1, 2, 3], expect: { lines: ['1x1', '2x1', '3x1', '9x1'], peak: 3, carts: 1 } });

await test('KO02-A01 first add 11 s, both products kept', {
  p: { add: (n) => (n === 1 ? { ms: 11000 } : {}) },
  ids: [1, 2],
  expect: { status: [200, 200], lines: ['1x1', '2x1'], requests: 2, peak: 1, carts: 1 }
});
await test('KO02-A02 first add 21 s, no competing cart', {
  p: { add: (n) => (n === 1 ? { ms: 21000 } : {}) },
  ids: [1, 2],
  expect: { status: [422, 422], requests: 1, carts: 0 },
  after: async () => {
    await sleep(2500);
    return carts.size === 1 && log.length === 1 && linesOf([...carts.keys()][0]).join() === '1x1';
  }
});
await test('KO02-A03 abort and hanging cart.js ends UI', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true } : {}), cart: { hang: true, afterAdd: true } },
  ids: [1, 2],
  expect: { status: [422, 422], ms: (v) => v < 5000, requests: (n, a) => a.cookies.every((c) => String(c.id) === '1') }
});
await test('KO02-A04 abort and cart.js HTTP error, no unlock', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}), cart: { status: 500, afterAdd: true } },
  ids: [1, 2],
  expect: { status: [422, 422], requests: (n, a) => a.cookies.every((c) => String(c.id) === '1') },
  after: async ({ page, add }) => {
    plan.cart = {};
    const before = carts.size;
    const again = await add(page, [3]);
    return again[0].status === 422 && carts.size === before && ![...carts.values()].some((m) => m.has('3'));
  }
});
await test('KO02-A05 lost response, empty cart, no retry or success', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}) },
  ids: [1, 2],
  expect: {
    status: [422, 422],
    requests: (n, a) => a.cookies.every((c) => String(c.id) === '1'),
    lines: []
  }
});
await test('KO02-A06 extra click in unknown does not open a cart', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}) },
  ids: [1],
  expect: { status: [422], requests: (n, a) => a.cookies.every((c) => String(c.id) === '1') },
  after: async ({ page, add }) => {
    const before = carts.size;
    const again = await add(page, [3]);
    return again[0].status === 422 && carts.size === before && ![...carts.values()].some((m) => m.has('3'));
  }
});
await test('KO02-A07 late empty reconcile does not undo a newer confirm', {
  p: { add: (n) => (n === 1 ? { ms: 9000 } : {}), cart: { ms: 5000, afterAdd: true } },
  ids: [1],
  expect: { status: [200], carts: 1 },
  after: async ({ page, add }) => {
    await sleep(5500);
    plan.cart = {};
    const second = await add(page, [2]);
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return second[0].status === 200 && carts.size === 1 && cart.items.length === 2;
  }
});
await test('KO02-A08 unknown outcome does not double quantity', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}) },
  ids: [1, 1],
  expect: { status: [422, 422], requests: (n, a) => a.cookies.every((c) => String(c.id) === '1') },
  after: async () => [...carts.values()].every((m) => (m.get('1') || 0) <= 1)
});
await test('KO02-A09 existing cart stays usable', { seed: 9, ids: [1, 2], expect: { lines: ['1x1', '2x1', '9x1'], carts: 1 } });
await test('KO02-A10 unknown add is not treated as success', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true } : {}) },
  ids: [1],
  expect: { status: [422], messages: (msgs) => msgs.every((m) => String(m).indexOf('კალათ') !== -1) }
});

await test('KO03-A01 jQuery 422 first add does not unlock without cart proof', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422 } : {}) },
  ids: [1],
  expect: { status: [422], requests: 1, carts: 0 },
  after: async ({ page, add }) => {
    const second = await add(page, [2]);
    return second[0].status === 422 && log.length === 1 && carts.size === 0;
  }
});
await test('KO03-A02 jQuery 422 while second product waits stays locked', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422 } : {}) },
  ids: [1, 2],
  expect: { status: [422, 422], requests: 1, carts: 0 }
});
await test('KO03-A03 fetch 422 matches jQuery lock without cart proof', {
  p: { add: (n) => (n === 1 ? { status: 422 } : {}) },
  ids: [1, 2],
  expect: { status: [422, 422], requests: 1, carts: 0 }
});
await test('KO03-A04 jQuery abort stays locked', {
  via: 'jquery',
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}) },
  ids: [1],
  expect: { status: [422], requests: (n, a) => a.cookies.every((c) => String(c.id) === '1') },
  after: async ({ page, add }) => {
    const before = carts.size;
    const again = await add(page, [3]);
    return again[0].status === 422 && carts.size === before && ![...carts.values()].some((m) => m.has('3'));
  }
});
await test('KO03-A05 jQuery hang keeps mutations locked', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { hang: true } : {}) },
  ids: [1, 2],
  expect: {
    status: [422, 422],
    requests: 1,
    carts: 0,
    ms: (v) => v >= 19000 && v < 26000,
    messages: (msgs) => msgs.every((m) => String(m).indexOf('კალათ') !== -1)
  }
});
await test('KO03-A06 jQuery 422 shows Shopify description', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422 } : {}) },
  ids: [1],
  expect: {
    status: [422],
    messages: (msgs) => msgs.length === 1 && msgs[0] === 'x'
  }
});
await test('KO03-A07 jQuery 500 stays unknown', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 500 } : {}) },
  ids: [1],
  expect: { status: [500], requests: 1, carts: 0 },
  after: async ({ page, add }) => {
    const again = await add(page, [2]);
    return again[0].status === 422 && String(again[0].message).indexOf('კალათ') !== -1 && carts.size === 0 && log.length === 1;
  }
});
await test('KO03-A08 extra click after jQuery 422 stays locked without cart proof', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422 } : {}) },
  ids: [1],
  expect: { status: [422], carts: 0 },
  after: async ({ page, add }) => {
    const again = await add(page, [3]);
    return again[0].status === 422 && log.length === 1 && carts.size === 0;
  }
});
await test('KO03-A09 extra click after jQuery abort cannot add', {
  via: 'jquery',
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}) },
  ids: [1],
  expect: { status: [422] },
  after: async ({ page, add }) => {
    const before = carts.size;
    const again = await add(page, [3]);
    return again[0].status === 422 && carts.size === before && ![...carts.values()].some((m) => m.has('3'));
  }
});
await test('KO03-A10 existing cart plus jQuery 422 stays usable', {
  via: 'jquery',
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 422 } : {}) },
  ids: [1, 2],
  expect: { status: [422, 200], lines: ['2x1', '9x1'], carts: 1 }
});
await test('KO03-A11 jQuery 422 then fetch add stays locked without cart proof', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422 } : {}) },
  ids: [1],
  expect: { status: [422], carts: 0 },
  after: async ({ page }) => {
    const second = await addFetch(page, [2]);
    return second[0].status === 422 && log.length === 1 && carts.size === 0;
  }
});
await test('KO03-A12 bare 4xx without Shopify JSON stays unknown', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422, bare: true } : {}) },
  ids: [1],
  expect: { requests: 1, carts: 0 },
  after: async ({ page, add }) => {
    const again = await add(page, [2]);
    return again[0].status === 422 && String(again[0].message).indexOf('კალათ') !== -1 && carts.size === 0 && log.length === 1;
  }
});
await test('KO03-A13 fetch abort still locks after KO03', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}) },
  ids: [1, 2],
  expect: {
    status: [422, 422],
    requests: (n, a) => a.cookies.every((c) => String(c.id) === '1'),
    lines: []
  }
});
await test('KO03-A14 fetch 500 after stall does not unlock a second cart', {
  p: { add: (n) => (n === 1 ? { ms: 11000, status: 500 } : {}) },
  ids: [1, 2],
  expect: { status: (s) => s[0] === 500 && s[1] === 422, requests: 1, carts: 0 }
});

await test('KO04-A01 jquery 422 mutation-free on established cart allows next add', {
  via: 'jquery',
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 422, description: 'Cannot find variant' } : {}) },
  ids: [1],
  expect: { status: [422], lines: ['9x1'], carts: 1 },
  after: async ({ page, add }) => {
    const second = await add(page, [2]);
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return second[0].status === 200 && cart.items.some((i) => Number(i.variant_id) === 2) && carts.size === 1;
  }
});
await test('KO04-A02 fetch 422 mutation-free matches jquery', {
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 422, description: 'Cannot find variant' } : {}) },
  ids: [1],
  expect: { status: [422], lines: ['9x1'], carts: 1 },
  after: async ({ page, add }) => {
    const second = await add(page, [2]);
    return second[0].status === 200 && carts.size === 1;
  }
});
await test('KO04-A03 jquery 422 partial mutation verifies cart', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422, apply: true, description: "You can't add more X to the cart." } : {}) },
  ids: [1],
  expect: { status: [422], requests: 1 },
  after: async ({ page, add }) => {
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    const second = await add(page, [2]);
    const after = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return cart.items.some((i) => Number(i.variant_id) === 1) && second[0].status === 200 && after.items.length === 2 && carts.size === 1;
  }
});
await test('KO04-A04 fetch 422 partial mutation verifies cart', {
  p: { add: (n) => (n === 1 ? { status: 422, apply: true, description: "You can't add more X to the cart." } : {}) },
  ids: [1],
  expect: { status: [422], requests: 1 },
  after: async ({ page, add }) => {
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    const second = await add(page, [2]);
    return cart.items.some((i) => Number(i.variant_id) === 1) && second[0].status === 200 && carts.size === 1;
  }
});
await test('KO04-A05 partial mutation without cookie stays locked', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422, apply: true, dropCookie: true } : {}) },
  ids: [1],
  expect: { status: [422], requests: 1 },
  after: async ({ page, add }) => {
    const again = await add(page, [2]);
    return again[0].status === 422 && log.length === 1 && ![...carts.values()].some((m) => m.has('2'));
  }
});
await test('KO04-A06 fetch 500 after possible mutation does not unlock', {
  p: { add: (n) => (n === 1 ? { status: 500, apply: true, dropCookie: true } : {}) },
  ids: [1],
  expect: { status: [500], requests: 1 },
  after: async ({ page, add }) => {
    const again = await add(page, [2]);
    return again[0].status !== 200 && log.filter((id) => String(id) === '2').length === 0 && ![...carts.values()].some((m) => m.has('2'));
  }
});
await test('KO04-A07 jquery 500 after possible mutation does not unlock', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 500, apply: true, dropCookie: true } : {}) },
  ids: [1],
  expect: { requests: 1 },
  after: async ({ page, add }) => {
    const again = await add(page, [2]);
    return again[0].status === 422 && log.filter((id) => String(id) === '2').length === 0 && ![...carts.values()].some((m) => m.has('2'));
  }
});
await test('KO04-A08 4xx without reliable error body stays conservative', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 422, bare: true, rawBody: '{nope' } : {}) },
  ids: [1],
  expect: { requests: 1, carts: 0 },
  after: async ({ page, add }) => {
    const again = await add(page, [2]);
    return again[0].status === 422 && log.length === 1;
  }
});
await test('KO04-A09 429 with Retry-After blocks premature follow-up', {
  p: { add: (n) => (n === 1 ? { status: 429, retryAfter: 2, description: 'Too Many Requests' } : {}) },
  ids: [1, 2],
  expect: { requests: 1, carts: 0 },
  after: async () => log.length === 1
});
await test('KO04-A10 429 without Retry-After stays bounded', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { status: 429, description: 'Too Many Requests' } : {}) },
  ids: [1, 2],
  expect: { requests: 1, ms: (v) => v < 8000 }
});
await test('KO04-A11 network abort after mutation is not retried', {
  p: { add: (n, id) => (String(id) === '1' ? { abort: true, apply: true } : {}) },
  ids: [1, 2],
  expect: { status: [422, 422], requests: (n, a) => a.cookies.every((c) => String(c.id) === '1') }
});
await test('KO04-A12 reconcile with confirmed cart syncs quantities', {
  p: { add: (n) => (n === 1 ? { status: 422, apply: true } : {}) },
  ids: [1],
  expect: { status: [422] },
  after: async ({ page }) => {
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return cart.item_count === 1 && Number(cart.items[0].variant_id) === 1;
  }
});
await test('KO04-A13 empty reconcile does not unlock', {
  p: { add: (n) => (n === 1 ? { status: 422 } : {}) },
  ids: [1],
  expect: { status: [422], carts: 0 },
  after: async ({ page, add }) => {
    const again = await add(page, [2]);
    return again[0].status === 422 && log.length === 1 && carts.size === 0;
  }
});
await test('KO04-A14 hanging reconcile ends UI and keeps lock', {
  p: { add: (n) => (n === 1 ? { status: 500 } : {}), cart: { hang: true, afterAdd: true } },
  ids: [1, 2],
  expect: { requests: 1, ms: (v) => v < 8000, status: (s) => s[0] === 500 && s[1] === 422 }
});
await test('KO04-A15 five fast adds keep every product', {
  ids: [1, 2, 3, 4, 5],
  expect: { lines: ['1x1', '2x1', '3x1', '4x1', '5x1'], requests: 5, carts: 1 }
});
await test('KO04-A16 multi-item partial success is not reported as full success', {
  ids: [1],
  expect: { requests: 1 },
  after: async ({ page }) => {
    reset({ add: () => ({ status: 422, apply: true, qty: 1, description: 'Only 1 item was added to your cart.' }) });
    await page.goto(url, { waitUntil: 'load' });
    const reply = await page.evaluate(() => fetch('/cart/add.js', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ id: 1, quantity: 2 }, { id: 2, quantity: 1 }] })
    }).then(async (r) => ({ status: r.status, ok: r.ok })));
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return reply.status === 422 && reply.ok === false && cart.item_count >= 1;
  }
});
await test('KO04-A17 existing cart stays consistent after error', {
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 422 } : {}) },
  ids: [1, 2],
  expect: { carts: 1, lines: (lines) => lines.includes('9x1') && lines.includes('2x1') }
});
await test('KO04-A18 confirmed success still covered by fly-to-cart suite', {
  ids: [1],
  expect: { status: [200], lines: ['1x1'], carts: 1 }
});
await test('KO04-A19 unconfirmed 422 is not treated as success', {
  p: { add: (n) => (n === 1 ? { status: 422, apply: true } : {}) },
  ids: [1],
  expect: { status: [422] }
});
await test('KO04-A20 Georgian unknown and rate-limit texts', {
  via: 'jquery',
  p: { add: (n) => (n === 1 ? { hang: true } : {}) },
  ids: [1],
  expect: { status: [422], ms: (v) => v >= 19000 && v < 26000, messages: (msgs) => msgs.every((m) => /კალათაში დამატების შედეგი უცნობია/.test(String(m)) && /შეამოწმოთ კალათა/.test(String(m))) },
  after: async ({ page }) => {
    reset({ add: () => ({ status: 429, retryAfter: 1 }) });
    await page.goto(url, { waitUntil: 'load' });
    const reply = await addJquery(page, [1]);
    return /მოთხოვნები დროებით შეიზღუდა/.test(String(reply[0].message)) && /სცადოთ თავიდან/.test(String(reply[0].message));
  }
});

async function skewNow(page, ms) {
  await page.evaluate((ms) => {
    if (!window.__realNow) {
      window.__realNow = Date.now.bind(Date);
      Date.now = function () { return window.__realNow() + (window.__skew || 0); };
    }
    window.__skew = ms;
  }, ms);
}

await test('KO05-A01 delayed 429 reconcile does not start a competing first add', {
  p: {
    add: (n, id) => (String(id) === '1' ? { status: 429, retryAfter: 2, apply: true, dropCookie: true, ms: 100 } : {}),
    cart: { afterAdd: true, ms: 1500, emptyWithoutCookie: true }
  },
  ids: [1],
  expect: { requests: 1, carts: 1 },
  after: async ({ page, add }) => {
    await new Promise((r) => setTimeout(r, 2100));
    const second = add(page, [2]);
    await new Promise((r) => setTimeout(r, 50));
    const third = await add(page, [3]);
    await second;
    return log.filter((id) => String(id) === '2' || String(id) === '3').length === 0 && carts.size === 1 && ![...carts.values()].some((m) => m.has('2') || m.has('3'));
  }
});
await test('KO05-A02 three adds after rate-limit expiry do not create separate carts', {
  p: {
    add: (n, id) => (String(id) === '1' ? { status: 429, retryAfter: 1, apply: true, dropCookie: true } : {}),
    cart: { afterAdd: true, emptyWithoutCookie: true }
  },
  ids: [1],
  expect: { requests: 1 },
  after: async ({ page, add }) => {
    await new Promise((r) => setTimeout(r, 1200));
    await Promise.all([add(page, [2]), add(page, [3]), add(page, [4])]);
    return log.length === 1 && carts.size === 1 && ![...carts.values()].some((m) => m.has('2') || m.has('3') || m.has('4'));
  }
});
await test('KO05-A03 empty GET after HTTP 429 keeps unknown mutation locked', {
  p: { add: (n, id) => (String(id) === '1' ? { status: 429, retryAfter: 1 } : {}), cart: { afterAdd: true } },
  ids: [1],
  expect: { requests: 1, carts: 0 },
  after: async ({ page, add }) => {
    await new Promise((r) => setTimeout(r, 1200));
    const again = await add(page, [2]);
    return again[0].status === 422 && log.length === 1 && carts.size === 0;
  }
});
await test('KO05-A04 stale GET from older generation does not overwrite newer state', {
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 422, description: 'Cannot find variant' } : {}), cart: { afterAdd: true, ms: 800 } },
  ids: [1],
  expect: { lines: ['9x1'], carts: 1 },
  after: async ({ page, add }) => {
    const second = await add(page, [2]);
    await new Promise((r) => setTimeout(r, 1000));
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    return second[0].status === 200 && cart.items.some((i) => Number(i.variant_id) === 2) && carts.size === 1;
  }
});
await test('KO05-A05 fetch 429 on established cart blocks the next POST', {
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 429, retryAfter: 120, description: 'Too Many Requests' } : {}) },
  ids: [1],
  expect: { requests: 2, carts: 1 },
  after: async ({ page, add }) => {
    const second = await add(page, [2]);
    return second[0].status === 422 && /მოთხოვნები დროებით შეიზღუდა/.test(String(second[0].message)) && log.filter((id) => String(id) === '2').length === 0;
  }
});
await test('KO05-A06 jquery 429 on established cart matches fetch', {
  via: 'jquery',
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 429, retryAfter: 120, description: 'Too Many Requests' } : {}) },
  ids: [1],
  expect: { carts: 1 },
  after: async ({ page, add }) => {
    const second = await add(page, [2]);
    return second[0].status === 422 && log.filter((id) => String(id) === '2').length === 0;
  }
});
await test('KO05-A07 Retry-After 120 seconds is not shortened to 60', {
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 429, retryAfter: 120 } : {}) },
  ids: [1],
  expect: { carts: 1 },
  after: async ({ page, add }) => {
    await skewNow(page, 61000);
    const second = await add(page, [2]);
    return second[0].status === 422 && log.filter((id) => String(id) === '2').length === 0;
  }
});
await test('KO05-A08 Retry-After HTTP-date keeps the full wait', {
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 429, retryAfter: new Date(Date.now() + 120000).toUTCString() } : {}) },
  ids: [1],
  expect: { carts: 1 },
  after: async ({ page, add }) => {
    await skewNow(page, 61000);
    const second = await add(page, [2]);
    return second[0].status === 422 && log.filter((id) => String(id) === '2').length === 0;
  }
});
await test('KO05-A09 missing Retry-After uses 4s fallback', {
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 429 } : {}) },
  ids: [1],
  expect: { carts: 1 },
  after: async ({ page, add }) => {
    const blocked = await add(page, [2]);
    await skewNow(page, 4100);
    const later = await add(page, [3]);
    return blocked[0].status === 422 && log.filter((id) => String(id) === '2').length === 0 && later[0].status === 200;
  }
});
await test('KO05-A10 longer Retry-After is not replaced by a shorter one', {
  seed: 9,
  p: {
    add: (n, id) => {
      if (String(id) === '1') return { status: 429, retryAfter: 8, ms: 80 };
      if (String(id) === '2') return { status: 429, retryAfter: 1, ms: 20 };
      return {};
    }
  },
  ids: [1, 2],
  expect: { carts: 1 },
  after: async ({ page, add }) => {
    await skewNow(page, 2000);
    const third = await add(page, [3]);
    return third[0].status === 422 && log.filter((id) => String(id) === '3').length === 0;
  }
});
await test('KO05-A11 fetch 422 hanging body ends UI and keeps mutation lock', {
  p: { add: (n) => (n === 1 ? { status: 422, hangBody: true } : {}) },
  ids: [1, 2],
  expect: { requests: 1, carts: 0, ms: (v) => v < 8000, status: (s) => s[0] === 422 && s[1] === 422 }
});
await test('KO05-A12 fetch 200 hanging body is not treated as success', {
  p: { add: (n) => (n === 1 ? { hangBody: true, apply: true } : {}) },
  ids: [1],
  expect: { requests: 1, ms: (v) => v < 8000, status: [422] },
  after: async () => log.filter((id) => String(id) === '1').length === 1
});
await test('KO05-A13 fetch 429 hanging body still honours Retry-After', {
  seed: 9,
  p: { add: (n, id) => (String(id) === '1' ? { status: 429, retryAfter: 30, hangBody: true } : {}) },
  ids: [1],
  expect: { ms: (v) => v < 4000, carts: 1 },
  after: async ({ page, actual, add }) => {
    const second = await add(page, [2]);
    return actual.status[0] === 429 && String((actual.retryAfter && actual.retryAfter[0]) || '') === '30' && second[0].status === 422 && log.filter((id) => String(id) === '2').length === 0;
  }
});
await (async () => {
  const name = 'KO05-A14 response.clone failure ends without unhandled rejection';
  if (ONLY.length && !ONLY.some((id) => name.includes(id))) return;
  reset({ add: () => ({ status: 422 }) });
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      Response.prototype.clone = function () { throw new Error('clone failed'); };
    });
    const t = Date.now();
    const reply = await addFetch(page, [1]);
    const rejects = await page.evaluate(() => window.__ko05rej || []);
    const actual = { status: reply[0].status, requests: log.length, ms: Date.now() - t, errors, rejects };
    pass(name, reply[0].status === 422 && log.length === 1 && !errors.length && rejects.length === 0 && actual.ms < 8000, actual);
  });
})();
await test('KO05-A15 invalid JSON body is not treated as success', {
  p: { add: (n) => (n === 1 ? { status: 422, bare: true, rawBody: '{nope' } : {}) },
  ids: [1, 2],
  expect: { requests: 1, carts: 0, status: (s) => s[0] === 422 && s[1] === 422 }
});
await test('KO05-A16 confirmed add still succeeds for fly-to-cart', {
  ids: [1],
  expect: { status: [200], lines: ['1x1'], carts: 1 }
});
await test('KO05-A17 five fast adds keep one cart with every product', {
  ids: [1, 2, 3, 4, 5],
  expect: { lines: ['1x1', '2x1', '3x1', '4x1', '5x1'], requests: 5, carts: 1 }
});
await test('KO05-A18 partial 422 still verifies the cart', {
  p: { add: (n) => (n === 1 ? { status: 422, apply: true, description: "You can't add more X to the cart." } : {}) },
  ids: [1],
  expect: { status: [422], requests: 1 },
  after: async ({ page, add }) => {
    const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
    const second = await add(page, [2]);
    return cart.items.some((i) => Number(i.variant_id) === 1) && second[0].status === 200 && carts.size === 1;
  }
});
await test('KO05-A19 HTTP 500 after possible mutation stays locked', {
  p: { add: (n) => (n === 1 ? { status: 500, apply: true, dropCookie: true } : {}) },
  ids: [1],
  expect: { status: [500], requests: 1 },
  after: async ({ page, add }) => {
    const again = await add(page, [2]);
    return again[0].status !== 200 && log.filter((id) => String(id) === '2').length === 0;
  }
});
await test('KO05-A20 hanging reconcile still ends UI and keeps lock', {
  p: { add: (n) => (n === 1 ? { status: 500 } : {}), cart: { hang: true, afterAdd: true } },
  ids: [1, 2],
  expect: { requests: 1, ms: (v) => v < 8000, status: (s) => s[0] === 500 && s[1] === 422 }
});

// Two tabs: each page has its own in-memory lock. Documented, not claimed fixed.
reset();
await (async () => {
  const ctx = await browser.createBrowserContext();
  const a = await ctx.newPage();
  const b = await ctx.newPage();
  await a.goto(url, { waitUntil: 'load' });
  await b.goto(url, { waitUntil: 'load' });
  await Promise.all([addFetch(a, [1]), addFetch(b, [2])]);
  await sleep(400);
  const cartA = await a.evaluate(() => fetch('/cart.js').then((r) => r.json()));
  const actual = { carts: carts.size, lines: cartA.items.map((i) => i.variant_id + 'x' + i.quantity), requests: log.length, peak };
  const lost = carts.size > 1 && cartA.items.length < 2;
  console.log(`KO01-TABS two tabs without cart: ${lost ? 'OPEN' : 'UNCHANGED'} ${JSON.stringify(actual)}`);
  await ctx.close();
})();

await browser.close(); server.close();
console.log(failed ? `SUMMARY FAIL ${failed}` : 'SUMMARY PASS');
process.exit(failed ? 1 : 0);
