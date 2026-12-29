#!/usr/bin/env node
/**
 * Parallel adds in a session without a cart. A local server keeps one cart per
 * cookie and issues a new cart to every add without a cookie, like Shopify.
 * No request leaves this machine.   MM_INVENTORY_JS=<file> tests another version.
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

let carts, log, seq, plan, active, peak;
const reset = (p = {}) => { carts = new Map(); log = []; seq = 0; plan = p; active = 0; peak = 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieOf = (req) => (/(?:^|;\s*)cart=([^;]+)/.exec(req.headers.cookie || '') || [])[1];
const cartJson = (id) => { const items = [...(carts.get(id) || new Map())].map(([v, q]) => ({ variant_id: Number(v), quantity: q })); return { items, item_count: items.reduce((n, i) => n + i.quantity, 0) }; };

const server = http.createServer(async (req, res) => {
  const send = (status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
  if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><body><script src="/vendor.js"></script><script src="/inventory.js"></script></body>'); }
  if (req.url === '/vendor.js') return res.end(fs.readFileSync(path.join(ROOT, 'assets/vendor.js')));
  if (req.url === '/inventory.js') return res.end(fs.readFileSync(INVENTORY));
  if (req.url === '/cart.js') return send(200, cartJson(cookieOf(req)));
  if (req.url !== '/cart/add.js') { res.writeHead(404); return res.end(); }
  let raw = ''; for await (const c of req) raw += c;
  const id = (/name="id"\r\n\r\n(\d+)/.exec(raw) || /(?:^|&)id=(\d+)/.exec(raw) || [])[1];
  const n = log.push(id); const p = (plan.add && plan.add(n)) || {};
  active += 1; peak = Math.max(peak, active);
  await sleep(p.ms || 200);
  active -= 1;
  if (p.status) return send(p.status, { status: p.status, message: 'Cart Error', description: 'x' });
  const cart = cookieOf(req) || 'c' + (seq += 1);
  if (!carts.has(cart)) carts.set(cart, new Map());
  carts.get(cart).set(id, (carts.get(cart).get(id) || 0) + 1);
  send(200, { variant_id: Number(id), id: Number(id), quantity: 1 }, { 'Set-Cookie': `cart=${cart}; path=/` });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
let failed = 0;

async function test(name, { p, seed, ids, via = 'fetch', expect }) {
  reset(p);
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: 'load' });
  const add = (list) => page.evaluate((list, via) => Promise.all(list.map((id) => {
    if (via === 'jquery') return new Promise((r) => window.jQuery.ajax({ type: 'POST', url: '/cart/add.js', data: 'quantity=1&id=' + id, dataType: 'json', success: () => r(200), error: (x) => r(x.status) }));
    const body = new FormData(); body.append('id', id); body.append('quantity', '1');
    return fetch('/cart/add.js', { method: 'POST', body }).then((r) => r.status);
  })), list, via);
  if (seed) { await add([seed]); peak = 0; }
  const t = Date.now();
  const status = await add(ids);
  const ms = Date.now() - t;
  const cart = await page.evaluate(() => fetch('/cart.js').then((r) => r.json()));
  const actual = { status, lines: cart.items.map((i) => i.variant_id + 'x' + i.quantity).sort(), requests: log.length, peak, carts: carts.size, ms, errors };
  const ok = !errors.length && Object.entries(expect).every(([k, v]) => (typeof v === 'function' ? v(actual[k]) : JSON.stringify(actual[k]) === JSON.stringify(v)));
  if (!ok) failed += 1;
  console.log(`${name}: ${ok ? 'PASS' : 'FAIL'} ${JSON.stringify(actual)}`);
  await ctx.close();
}

await test('FC01 two products, no cart', { ids: [1, 2], expect: { status: [200, 200], lines: ['1x1', '2x1'], requests: 2, carts: 1 } });
await test('FC02 five products, no cart', { ids: [1, 2, 3, 4, 5], expect: { lines: ['1x1', '2x1', '3x1', '4x1', '5x1'], requests: 5, carts: 1 } });
await test('FC03 jQuery adds, no cart', { via: 'jquery', ids: [1, 2], expect: { status: [200, 200], lines: ['1x1', '2x1'], requests: 2, carts: 1 } });
await test('FC04 existing cart stays parallel', { seed: 9, ids: [1, 2, 3], expect: { lines: ['1x1', '2x1', '3x1', '9x1'], requests: 4, peak: 3, carts: 1 } });
await test('FC05 first add fails, others kept', { p: { add: (n) => (n === 1 ? { status: 422 } : {}) }, ids: [1, 2, 3], expect: { status: [422, 200, 200], lines: ['2x1', '3x1'], requests: 3, carts: 1 } });
await test('FC06 stalled first add releases others after 8 s', { p: { add: (n) => (n === 1 ? { ms: 11000, status: 500 } : {}) }, ids: [1, 2], expect: { status: [500, 200], lines: ['2x1'], requests: 2, ms: (v) => v < 12500 } });
await test('FC07 same product twice', { ids: [1, 1], expect: { status: [200, 200], lines: ['1x2'], requests: 2, carts: 1 } });
await test('FC08 single add, no delay', { ids: [1], expect: { lines: ['1x1'], requests: 1, ms: (v) => v < 1000 } });
await browser.close(); server.close();
console.log(failed ? `SUMMARY FAIL ${failed}` : 'SUMMARY PASS');
process.exit(failed ? 1 : 0);
