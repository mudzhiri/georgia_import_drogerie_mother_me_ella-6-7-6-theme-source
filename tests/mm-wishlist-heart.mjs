#!/usr/bin/env node
/**
 * MOT-006 animated wishlist heart tests.
 *
 *   node tests/mm-wishlist-heart.mjs
 *   MM_WISHLIST_JS=assets/mm-wishlist.js MM_CARD_CSS=assets/mm-product-card.css node tests/mm-wishlist-heart.mjs
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STORE = process.env.MM_STORE || 'https://motherandme.ge';
const CHROME = process.env.MM_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LOCAL = {
  js: process.env.MM_WISHLIST_JS ? fs.readFileSync(path.resolve(ROOT, process.env.MM_WISHLIST_JS), 'utf8') : '',
  cardCss: process.env.MM_CARD_CSS ? fs.readFileSync(path.resolve(ROOT, process.env.MM_CARD_CSS), 'utf8') : '',
  pdpCss: process.env.MM_PDP_CSS ? fs.readFileSync(path.resolve(ROOT, process.env.MM_PDP_CSS), 'utf8') : '',
  iconsCss: process.env.MM_ICONS_CSS ? fs.readFileSync(path.resolve(ROOT, process.env.MM_ICONS_CSS), 'utf8') : '',
};

function loadPuppeteer() {
  for (const id of ['puppeteer-core', '/tmp/mot001-npm/node_modules/puppeteer-core', '/tmp/mm015-puppeteer/node_modules/puppeteer-core']) {
    try { return require(id); } catch {}
  }
  throw new Error('puppeteer-core not found');
}

const puppeteer = loadPuppeteer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(browser, { path: pathname = '/', width = 1440, reduced = false } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setViewport({ width, height: width >= 1025 ? 1080 : 844, isMobile: width < 1025, hasTouch: width < 1025 });
  if (LOCAL.js || LOCAL.cardCss || LOCAL.pdpCss || LOCAL.iconsCss) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();
      if (LOCAL.js && url.includes('mm-wishlist.js')) {
        req.respond({ status: 200, contentType: 'application/javascript', body: LOCAL.js }).catch(() => {});
        return;
      }
      if (LOCAL.cardCss && url.includes('mm-product-card.css')) {
        req.respond({ status: 200, contentType: 'text/css', body: LOCAL.cardCss }).catch(() => {});
        return;
      }
      if (LOCAL.pdpCss && url.includes('mm-product-gallery.css')) {
        req.respond({ status: 200, contentType: 'text/css', body: LOCAL.pdpCss }).catch(() => {});
        return;
      }
      if (LOCAL.iconsCss && url.includes('mm-icons.css')) {
        req.respond({ status: 200, contentType: 'text/css', body: LOCAL.iconsCss }).catch(() => {});
        return;
      }
      req.continue().catch(() => {});
    });
  }
  await page.goto(new URL(pathname, STORE).toString(), { waitUntil: 'networkidle2', timeout: 55000 });
  await page.evaluate(() => localStorage.removeItem('wishlistItem'));
  await page.reload({ waitUntil: 'networkidle2', timeout: 55000 });
  await sleep(700);
  return { page, errors };
}

function scaleOf(transform) {
  const m = String(transform || '').match(/matrix\(([^)]+)\)/);
  return m ? parseFloat(m[1].split(',')[0]) || 1 : 1;
}

async function firstWishlist(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('.mm-card-wishlist[data-wishlist-handle], .mm-pdp-actions__wishlist[data-wishlist-handle]');
    if (!btn) return null;
    btn.scrollIntoView({ block: 'center' });
    return {
      handle: btn.getAttribute('data-wishlist-handle'),
      pressed: btn.getAttribute('aria-pressed'),
      label: btn.getAttribute('aria-label') || '',
      added: btn.classList.contains('wishlist-added'),
      animating: btn.classList.contains('is-animating'),
    };
  });
}

async function readState(page, handle) {
  return page.evaluate((want) => {
    const buttons = [...document.querySelectorAll('[data-wishlist][data-wishlist-handle="' + want + '"]')];
    const btn = buttons[0];
    const icon = btn && (btn.querySelector('.mm-card-wishlist__icon--filled, .mm-pdp-actions__icon--filled') || btn);
    const outline = btn && btn.querySelector('.mm-card-wishlist__icon--outline, .mm-pdp-actions__icon--outline');
    const filled = btn && btn.querySelector('.mm-card-wishlist__icon--filled, .mm-pdp-actions__icon--filled');
    const box = btn ? btn.getBoundingClientRect() : null;
    const badges = [...document.querySelectorAll('[data-wishlist-count]')].map((el) => el.textContent.trim());
    let list = [];
    try { list = JSON.parse(localStorage.getItem('wishlistItem') || '[]'); } catch {}
    return {
      count: buttons.length,
      added: Boolean(btn && btn.classList.contains('wishlist-added')),
      pressed: btn ? btn.getAttribute('aria-pressed') : null,
      label: btn ? btn.getAttribute('aria-label') || '' : '',
      animating: Boolean(btn && btn.classList.contains('is-animating')),
      outlineDisplay: outline ? getComputedStyle(outline).display : '',
      filledDisplay: filled ? getComputedStyle(filled).display : '',
      iconTransform: icon ? getComputedStyle(icon).transform : '',
      btnTransform: btn ? getComputedStyle(btn).transform : '',
      btnW: box ? Math.round(box.width) : 0,
      btnH: box ? Math.round(box.height) : 0,
      badges,
      list,
      allAdded: buttons.every((el) => el.classList.contains('wishlist-added')),
      anyAnimatingOther: buttons.slice(1).some((el) => el.classList.contains('is-animating')),
    };
  }, handle);
}

async function clickHandle(page, handle) {
  await page.evaluate((want) => {
    const btn = document.querySelector('[data-wishlist][data-wishlist-handle="' + want + '"]');
    if (btn) btn.click();
  }, handle);
}

const results = { tests: {}, evidence: {}, local: Boolean(LOCAL.js || LOCAL.cardCss) };
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--hide-scrollbars', '--no-sandbox'],
});

try {
  const { page, errors } = await open(browser, { width: 1440 });
  const first = await firstWishlist(page);
  if (!first) throw new Error('no wishlist button');
  const handle = first.handle;
  const rest = await readState(page, handle);
  results.evidence.A01 = { first, rest };
  results.tests.A01 = rest && !rest.added && rest.pressed === 'false' && rest.outlineDisplay !== 'none' && /[\u10A0-\u10FF]/.test(rest.label) ? 'PASS' : 'FAIL';

  await clickHandle(page, handle);
  await sleep(40);
  const added = await readState(page, handle);
  results.evidence.A02 = added;
  results.tests.A02 = added.added && added.pressed === 'true' && added.filledDisplay !== 'none' ? 'PASS' : 'FAIL';

  const samples = [];
  const btnSizes = [];
  for (let i = 0; i < 12; i += 1) {
    const snap = await readState(page, handle);
    samples.push(scaleOf(snap.iconTransform));
    btnSizes.push({ w: snap.btnW, h: snap.btnH, btnScale: scaleOf(snap.btnTransform) });
    await sleep(30);
  }
  results.evidence.A03 = { samples, btnSizes, animating: added.animating };
  const mid = samples.filter((s) => s > 1.02 || s < 0.99);
  results.tests.A03 = mid.length >= 1 ? 'PASS' : 'FAIL';
  results.tests.A03_btn = btnSizes.every((s) => s.w === rest.btnW && s.h === rest.btnH) ? 'PASS' : 'FAIL';

  await sleep(460);
  const settled = await readState(page, handle);
  results.evidence.A04 = { scale: scaleOf(settled.iconTransform), animating: settled.animating };
  results.tests.A04 = Math.abs(scaleOf(settled.iconTransform) - 1) < 0.03 && !settled.animating ? 'PASS' : 'FAIL';

  await clickHandle(page, handle);
  await sleep(80);
  const removed = await readState(page, handle);
  results.evidence.A05 = removed;
  results.tests.A05 = !removed.added && removed.pressed === 'false' && removed.outlineDisplay !== 'none' && !removed.animating ? 'PASS' : 'FAIL';

  await clickHandle(page, handle);
  await sleep(30);
  await clickHandle(page, handle);
  await sleep(30);
  await clickHandle(page, handle);
  await sleep(80);
  const rapid = await readState(page, handle);
  results.evidence.A06 = rapid;
  results.tests.A06 = rapid.added && rapid.list.includes(handle) && rapid.pressed === 'true' ? 'PASS' : 'FAIL';

  const beforeTen = await readState(page, handle);
  for (let i = 0; i < 10; i += 1) {
    await clickHandle(page, handle);
    await sleep(20);
  }
  await sleep(80);
  const ten = await readState(page, handle);
  results.evidence.A07 = { beforeTen, ten };
  const expectAdded = beforeTen.added;
  results.tests.A07 = ten.added === expectAdded && ten.list.includes(handle) === expectAdded && ten.pressed === (expectAdded ? 'true' : 'false') ? 'PASS' : 'FAIL';

  const beforeStore = await readState(page, handle);
  if (!beforeStore.added) await clickHandle(page, handle);
  await sleep(60);
  const stored = await readState(page, handle);
  results.evidence.A08 = stored.list;
  results.tests.A08 = Array.isArray(stored.list) && stored.list.includes(handle) ? 'PASS' : 'FAIL';
  results.evidence.A09 = stored.badges;
  results.tests.A09 = stored.badges.length === 0 || stored.badges.every((n) => n === String(stored.list.length)) ? 'PASS' : 'FAIL';

  await page.reload({ waitUntil: 'networkidle2', timeout: 55000 });
  await sleep(700);
  const reloaded = await readState(page, handle);
  results.evidence.A10 = reloaded;
  results.tests.A10 = reloaded.added && reloaded.list.includes(handle) ? 'PASS' : 'FAIL';
  await page.evaluate(() => localStorage.removeItem('wishlistItem'));
  await page.close();

  {
    const { page: p2 } = await open(browser, { path: '/collections/all', width: 1440 });
    const info = await p2.evaluate(() => {
      const counts = {};
      document.querySelectorAll('.mm-card-wishlist[data-wishlist-handle]').forEach((btn) => {
        const h = btn.getAttribute('data-wishlist-handle');
        counts[h] = (counts[h] || 0) + 1;
      });
      const dup = Object.keys(counts).find((h) => counts[h] > 1);
      const firstBtn = document.querySelector('.mm-card-wishlist[data-wishlist-handle]');
      return { dup, handle: dup || (firstBtn && firstBtn.getAttribute('data-wishlist-handle')) };
    });
    if (!info.handle) {
      results.tests.A11 = 'FAIL';
      results.evidence.A11 = { info, reason: 'no wishlist button' };
    } else {
      if (!info.dup) {
        await p2.evaluate((handle) => {
          const src = document.querySelector('.mm-card-wishlist[data-wishlist-handle="' + handle + '"]');
          if (!src) return;
          const clone = src.cloneNode(true);
          clone.setAttribute('data-mm-ko01-clone', '1');
          src.parentElement.appendChild(clone);
        }, info.handle);
      }
      await clickHandle(p2, info.handle);
      await sleep(80);
      const sync = await readState(p2, info.handle);
      results.evidence.A11 = { info, sync };
      results.tests.A11 = sync.count >= 2 && sync.added && sync.allAdded && !sync.anyAnimatingOther ? 'PASS' : 'FAIL';
    }
    await p2.close();
  }

  {
    const { page: a } = await open(browser, { width: 1440 });
    const h = (await firstWishlist(a)).handle;
    const b = await browser.newPage();
    await b.goto(STORE + '/', { waitUntil: 'networkidle2', timeout: 55000 });
    await clickHandle(a, h);
    await sleep(200);
    await b.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'wishlistItem' })));
    await sleep(120);
    const other = await readState(b, h);
    results.evidence.A12 = other;
    results.tests.A12 = other.added && other.list.includes(h) ? 'PASS' : 'FAIL';
    await a.evaluate(() => localStorage.removeItem('wishlistItem'));
    await a.close();
    await b.close();
  }

  {
    const { page: p } = await open(browser, { width: 1440 });
    const h = (await firstWishlist(p)).handle;
    await p.evaluate(() => {
      const orig = localStorage.setItem.bind(localStorage);
      localStorage.setItem = function (key) {
        if (key === 'wishlistItem') throw new Error('quota');
        return orig.apply(localStorage, arguments);
      };
    });
    await clickHandle(p, h);
    await sleep(80);
    const failed = await readState(p, h);
    results.evidence.A13 = failed;
    results.tests.A13 = !failed.added && !failed.animating && failed.pressed === 'false' && !failed.list.includes(h) ? 'PASS' : 'FAIL';
    await p.close();
  }

  {
    const { page: p } = await open(browser, { width: 1440 });
    await p.keyboard.press('Tab');
    const focused = await p.evaluate(() => {
      const btn = document.querySelector('.mm-card-wishlist');
      btn.focus();
      const cs = getComputedStyle(btn);
      return {
        active: document.activeElement === btn,
        outline: cs.outlineStyle,
        w: Math.round(btn.getBoundingClientRect().width),
        h: Math.round(btn.getBoundingClientRect().height),
      };
    });
    await p.keyboard.press('Enter');
    await sleep(80);
    const after = await readState(p, (await firstWishlist(p)).handle);
    results.evidence.A14 = { focused, after };
    results.tests.A14 = focused.active && focused.w >= 44 && focused.h >= 44 && after.added ? 'PASS' : 'FAIL';
    await p.close();
  }

  {
    const { page: p } = await open(browser, { width: 1440, reduced: true });
    const h = (await firstWishlist(p)).handle;
    await clickHandle(p, h);
    await sleep(40);
    const samplesR = [];
    for (let i = 0; i < 6; i += 1) {
      samplesR.push(scaleOf((await readState(p, h)).iconTransform));
      await sleep(30);
    }
    const red = await readState(p, h);
    results.evidence.A15 = { samplesR, red };
    results.tests.A15 = red.added && !red.animating && samplesR.every((s) => Math.abs(s - 1) < 0.03) ? 'PASS' : 'FAIL';
    await p.close();
  }

  {
    const { page: p } = await open(browser, { width: 1440 });
    const h = (await firstWishlist(p)).handle;
    await clickHandle(p, h);
    await sleep(80);
    const wishUrl = await p.evaluate(() => {
      const link = document.querySelector('a[href*="wishlist"], a[href*="wish-list"]');
      return link ? link.href : '';
    });
    if (!wishUrl) {
      results.tests.A16 = 'BLOCKED';
      results.evidence.A16 = { wishUrl };
    } else {
      await p.goto(wishUrl, { waitUntil: 'networkidle2', timeout: 55000 });
      await sleep(900);
      const before = await p.evaluate(() => document.querySelectorAll('[data-wishlist-container] [data-wishlist]').length);
      await p.evaluate(() => {
        const btn = document.querySelector('[data-wishlist-container] [data-wishlist]');
        if (btn) btn.click();
      });
      await sleep(500);
      const empty = await p.evaluate(() => ({
        empty: Boolean(document.querySelector('.mm-wishlist-empty, [data-wishlist-container].is-empty')),
        buttons: document.querySelectorAll('[data-wishlist-container] [data-wishlist]').length,
        list: JSON.parse(localStorage.getItem('wishlistItem') || '[]'),
      }));
      results.evidence.A16 = { before, empty, wishUrl };
      results.tests.A16 = empty.list.length === 0 && (empty.empty || empty.buttons === 0) ? 'PASS' : 'FAIL';
    }
    await p.close();
  }

  {
    const { page: p } = await open(browser, { width: 1440 });
    const href = await p.evaluate(() => {
      const link = document.querySelector('.mm-card-media a.mm-card-media__link, .mm-card-media a.card-link, a[href*="/products/"]');
      return link ? link.getAttribute('href') : '';
    });
    const atc = await p.evaluate(async () => {
      const btn = document.querySelector('[data-mm-add-to-cart]');
      if (!btn) return { found: false };
      btn.click();
      await new Promise((r) => setTimeout(r, 1200));
      return { found: true, ok: btn.classList.contains('is-success') || btn.classList.contains('is-loading') || btn.disabled };
    });
    results.evidence.A17 = { href, atc };
    results.tests.A17 = /\/products\//.test(href) && atc.found && atc.ok ? 'PASS' : 'FAIL';
    await p.close();
  }

  {
    const widths = [320, 390, 768, 1024, 1440, 1920];
    const rows = {};
    for (const width of widths) {
      const { page: p } = await open(browser, { width });
      const h = (await firstWishlist(p)).handle;
      const restW = await readState(p, h);
      await clickHandle(p, h);
      await sleep(80);
      const on = await readState(p, h);
      rows[width] = { restW: restW.btnW, restH: restW.btnH, added: on.added, w: on.btnW, h: on.btnH };
      await p.close();
    }
    results.evidence.responsive = rows;
    results.tests.responsive = Object.values(rows).every((r) => r.added && r.w >= 44 && r.h >= 44) ? 'PASS' : 'FAIL';
  }

  {
    const { page: p } = await open(browser, { width: 390 });
    const nav = await p.evaluate(() => {
      const links = [...document.querySelectorAll('a[href*="wishlist"], a[href*="wish-list"]')];
      const toggles = links.filter((a) => a.hasAttribute('data-wishlist'));
      return { links: links.length, toggles: toggles.length };
    });
    results.evidence.navHearts = nav;
    results.tests.navHearts = nav.toggles === 0 ? 'PASS' : 'FAIL';
    await p.close();
  }

  results.tests.A20 = errors.filter((e) => !/\$ is not defined/.test(e)).length === 0 ? 'PASS' : 'FAIL';
  results.evidence.A20 = errors;
} finally {
  await browser.close();
}

const failed = Object.entries(results.tests).filter(([, v]) => v !== 'PASS' && v !== 'BLOCKED');
results.summary = failed.length ? 'FAIL' : 'PASS';
const outPath = process.env.MM_TEST_OUT || path.join(ROOT, 'tests/mm-wishlist-heart.last.json');
fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
console.log(JSON.stringify({ summary: results.summary, tests: results.tests, A03: results.evidence.A03, A04: results.evidence.A04 }, null, 2));
process.exit(failed.length ? 1 : 0);
