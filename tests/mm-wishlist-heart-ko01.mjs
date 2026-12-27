#!/usr/bin/env node
/**
 * MOT-006-KO-01 wishlist heartbeat synchronization tests.
 *
 *   node tests/mm-wishlist-heart-ko01.mjs
 *   MM_WISHLIST_JS=assets/mm-wishlist.js node tests/mm-wishlist-heart-ko01.mjs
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
const LOCAL_JS = process.env.MM_WISHLIST_JS
  ? fs.readFileSync(path.resolve(ROOT, process.env.MM_WISHLIST_JS), 'utf8')
  : '';

function loadPuppeteer() {
  for (const id of ['puppeteer-core', '/tmp/mot001-npm/node_modules/puppeteer-core', '/tmp/mm015-puppeteer/node_modules/puppeteer-core']) {
    try { return require(id); } catch {}
  }
  throw new Error('puppeteer-core not found');
}

const puppeteer = loadPuppeteer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(browser) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  await page.setViewport({ width: 1440, height: 1080 });
  if (LOCAL_JS) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().includes('mm-wishlist.js')) {
        req.respond({ status: 200, contentType: 'application/javascript', body: LOCAL_JS }).catch(() => {});
        return;
      }
      req.continue().catch(() => {});
    });
  }
  await page.goto(STORE + '/', { waitUntil: 'networkidle2', timeout: 55000 });
  await page.evaluate(() => localStorage.removeItem('wishlistItem'));
  await page.reload({ waitUntil: 'networkidle2', timeout: 55000 });
  await sleep(700);
  return { page, errors };
}

async function fixture(page) {
  return page.evaluate(() => {
    const buttons = [...document.querySelectorAll('.mm-card-wishlist[data-wishlist-handle]')];
    if (!buttons.length) return null;
    const source = buttons[0];
    const handle = source.getAttribute('data-wishlist-handle');
    const other = buttons.find((btn) => btn.getAttribute('data-wishlist-handle') !== handle);
    let pair = [...document.querySelectorAll('.mm-card-wishlist[data-wishlist-handle="' + handle + '"]')];
    if (pair.length < 2) {
      const clone = source.cloneNode(true);
      clone.setAttribute('data-mm-ko01-clone', '1');
      clone.removeAttribute('id');
      source.parentElement.appendChild(clone);
    }
    pair = [...document.querySelectorAll('.mm-card-wishlist[data-wishlist-handle="' + handle + '"]')];
    pair.forEach((btn, i) => btn.setAttribute('data-mm-ko01-slot', i === 0 ? 'A' : 'B'));
    if (other) other.setAttribute('data-mm-ko01-slot', 'C');
    source.scrollIntoView({ block: 'center' });
    return {
      handle,
      otherHandle: other ? other.getAttribute('data-wishlist-handle') : '',
      count: pair.length,
    };
  });
}

async function clickSlot(page, slot) {
  await page.evaluate((want) => {
    const btn = document.querySelector('[data-mm-ko01-slot="' + want + '"]');
    if (btn) btn.click();
  }, slot);
}

async function readPair(page, handle) {
  return page.evaluate((want) => {
    const buttons = [...document.querySelectorAll('.mm-card-wishlist[data-wishlist-handle="' + want + '"]')];
    const bySlot = (slot) => document.querySelector('[data-mm-ko01-slot="' + slot + '"]');
    const snap = (btn) => btn ? {
      added: btn.classList.contains('wishlist-added'),
      animating: btn.classList.contains('is-animating'),
      token: btn.getAttribute('data-mm-wl-beat') || '',
      pressed: btn.getAttribute('aria-pressed'),
    } : null;
    let list = [];
    try { list = JSON.parse(localStorage.getItem('wishlistItem') || '[]'); } catch {}
    return {
      count: buttons.length,
      A: snap(bySlot('A')),
      B: snap(bySlot('B')),
      C: snap(bySlot('C')),
      list,
    };
  }, handle);
}

const results = { tests: {}, evidence: {}, localJs: Boolean(LOCAL_JS) };
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--hide-scrollbars', '--no-sandbox'],
});

try {
  {
    const { page } = await open(browser);
    const fix = await fixture(page);
    results.evidence.KO01_A01 = fix;
    results.tests.KO01_A01 = fix && fix.count >= 2 && fix.handle ? 'PASS' : 'FAIL';

    if (results.tests.KO01_A01 !== 'PASS') {
      results.tests.KO01_A02 = 'FAIL';
      results.tests.KO01_A03 = 'FAIL';
      results.tests.KO01_A04 = 'FAIL';
      results.tests.KO01_A05 = 'FAIL';
      results.tests.KO01_A06 = 'FAIL';
      results.tests.KO01_A07 = 'FAIL';
    } else {
      await clickSlot(page, 'A');
      await sleep(100);
      const afterAdd = await readPair(page, fix.handle);
      await clickSlot(page, 'B');
      await sleep(20);
      const afterRemove = await readPair(page, fix.handle);
      results.evidence.KO01_A02 = { afterAdd, afterRemove };
      results.tests.KO01_A02 = afterAdd.A.animating && afterAdd.B.added && !afterAdd.B.animating
        && !afterRemove.A.added && !afterRemove.B.added
        && !afterRemove.A.animating && !afterRemove.B.animating
        && !afterRemove.list.includes(fix.handle)
        ? 'PASS' : 'FAIL';

      await clickSlot(page, 'A');
      await sleep(40);
      await clickSlot(page, 'B');
      await sleep(40);
      await clickSlot(page, 'B');
      await sleep(20);
      const readd = await readPair(page, fix.handle);
      results.evidence.KO01_A03 = readd;
      results.tests.KO01_A03 = readd.A.added && readd.B.added
        && !readd.A.animating && readd.B.animating
        && readd.list.includes(fix.handle)
        ? 'PASS' : 'FAIL';
      await page.close();
    }
  }

  {
    const { page } = await open(browser);
    const fix = await fixture(page);
    if (!fix || fix.count < 2) {
      results.tests.KO01_A04 = 'FAIL';
      results.tests.KO01_A05 = 'FAIL';
    } else {
      await clickSlot(page, 'A');
      await sleep(80);
      const beating = await readPair(page, fix.handle);
      await page.evaluate((handle) => {
        const list = JSON.parse(localStorage.getItem('wishlistItem') || '[]').filter((h) => h !== handle);
        localStorage.setItem('wishlistItem', JSON.stringify(list));
        window.dispatchEvent(new StorageEvent('storage', { key: 'wishlistItem', newValue: JSON.stringify(list) }));
      }, fix.handle);
      await sleep(80);
      const afterStorage = await readPair(page, fix.handle);
      results.evidence.KO01_A04 = { beating, afterStorage };
      results.tests.KO01_A04 = beating.A.animating
        && !afterStorage.A.animating && !afterStorage.B.animating
        && !afterStorage.A.added && !afterStorage.list.includes(fix.handle)
        ? 'PASS' : 'FAIL';

      await page.evaluate((handle) => {
        localStorage.setItem('wishlistItem', JSON.stringify([handle]));
        window.dispatchEvent(new StorageEvent('storage', { key: 'wishlistItem', newValue: JSON.stringify([handle]) }));
      }, fix.handle);
      await sleep(80);
      const externalAdd = await readPair(page, fix.handle);
      results.evidence.KO01_A05 = externalAdd;
      results.tests.KO01_A05 = externalAdd.A.added && externalAdd.B.added
        && !externalAdd.A.animating && !externalAdd.B.animating
        ? 'PASS' : 'FAIL';
    }
    await page.close();
  }

  {
    const { page } = await open(browser);
    const fix = await fixture(page);
    if (!fix || fix.count < 2) {
      results.tests.KO01_A06 = 'FAIL';
    } else {
      await clickSlot(page, 'A');
      const firstToken = (await readPair(page, fix.handle)).A.token;
      await sleep(50);
      await clickSlot(page, 'A');
      await sleep(20);
      await clickSlot(page, 'A');
      await sleep(20);
      const restarted = await readPair(page, fix.handle);
      await sleep(360);
      const still = await readPair(page, fix.handle);
      results.evidence.KO01_A06 = { firstToken, restarted, still };
      results.tests.KO01_A06 = restarted.A.animating
        && restarted.A.token !== firstToken
        && still.A.animating
        && still.A.added
        ? 'PASS' : 'FAIL';
    }
    await page.close();
  }

  {
    const { page } = await open(browser);
    const fix = await fixture(page);
    if (!fix || !fix.otherHandle) {
      results.tests.KO01_A07 = 'FAIL';
      results.evidence.KO01_A07 = { reason: 'second product missing' };
    } else {
      await clickSlot(page, 'A');
      await sleep(40);
      await clickSlot(page, 'C');
      await sleep(20);
      const both = await readPair(page, fix.handle);
      await clickSlot(page, 'B');
      await sleep(20);
      const after = await readPair(page, fix.handle);
      results.evidence.KO01_A07 = { both, after };
      results.tests.KO01_A07 = both.C && both.C.animating
        && after.C && after.C.animating && after.C.added
        && !after.A.animating && !after.A.added
        ? 'PASS' : 'FAIL';
    }
    await page.close();
  }
} finally {
  await browser.close();
}

const failed = Object.entries(results.tests).filter(([, v]) => v !== 'PASS');
results.summary = failed.length ? 'FAIL' : 'PASS';
const outPath = process.env.MM_TEST_OUT || path.join(ROOT, 'tests/mm-wishlist-heart-ko01.last.json');
fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
