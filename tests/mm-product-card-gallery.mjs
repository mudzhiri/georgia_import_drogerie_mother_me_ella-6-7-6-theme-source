#!/usr/bin/env node
/**
 * MOT-004 Photo Switch lifecycle tests.
 * Controllable image delays via request interception.
 *
 *   node tests/mm-product-card-gallery.mjs
 *   MM_GALLERY_JS=assets/mm-product-card.js MM_STORE=https://motherandme.ge node tests/mm-product-card-gallery.mjs
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STORE = process.env.MM_STORE || 'https://motherandme.ge';
const PREVIEW = process.env.MM_PREVIEW_THEME_ID || '';
const LOCAL_JS = process.env.MM_GALLERY_JS
  ? fs.readFileSync(path.resolve(ROOT, process.env.MM_GALLERY_JS), 'utf8')
  : '';
const DELAY_MS = Number(process.env.MM_IMAGE_DELAY_MS || 550);
const CHROME = process.env.MM_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function loadPuppeteer() {
  const candidates = [
    'puppeteer-core',
    '/tmp/mot001-npm/node_modules/puppeteer-core',
    '/tmp/mm015-puppeteer/node_modules/puppeteer-core',
  ];
  for (const id of candidates) {
    try { return require(id); } catch {}
  }
  throw new Error('puppeteer-core not found');
}

const puppeteer = loadPuppeteer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pageUrl(pathname) {
  const url = new URL(pathname, STORE);
  if (PREVIEW) url.searchParams.set('preview_theme_id', PREVIEW);
  return url.toString();
}

function isCdnImage(url) {
  return /\.(png|jpe?g|webp|gif)(\?|$)/i.test(url) && url.includes('/cdn/shop/');
}

async function open(browser, { path = '/', width = 1440, delay = false, reduced = false, failNeedle = '' } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setViewport({
    width,
    height: width >= 1025 ? 1080 : 844,
    isMobile: width < 1025,
    hasTouch: width < 1025,
  });
  await page.setRequestInterception(true);
  const control = { delay: false, failNeedle, delayNeedles: {} };
  page.on('request', (req) => {
    const url = req.url();
    if (LOCAL_JS && url.includes('mm-product-card.js')) {
      req.respond({ status: 200, contentType: 'application/javascript', body: LOCAL_JS }).catch(() => {});
      return;
    }
    if (control.failNeedle && url.includes(control.failNeedle)) {
      req.abort().catch(() => {});
      return;
    }
    const extra = Object.keys(control.delayNeedles).find((needle) => needle && url.includes(needle));
    if (extra) {
      setTimeout(() => req.continue().catch(() => {}), control.delayNeedles[extra]);
      return;
    }
    if (control.delay && isCdnImage(url)) {
      setTimeout(() => req.continue().catch(() => {}), DELAY_MS);
      return;
    }
    req.continue().catch(() => {});
  });
  await page.goto(pageUrl(path), { waitUntil: 'networkidle2', timeout: 55000 });
  await sleep(700);
  control.delay = delay;
  const handle = await page.evaluateHandle(() => {
    return [...document.querySelectorAll('[data-mm-card-gallery]')].find((g) => {
      try { return JSON.parse(g.getAttribute('data-mm-images') || '[]').length >= 3; } catch { return false; }
    }) || document.querySelector('[data-mm-card-gallery]');
  });
  const gallery = handle.asElement();
  if (gallery) await gallery.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await sleep(120);
  return { page, gallery, errors, control };
}

async function snap(page) {
  return page.evaluate(() => {
    const gal = [...document.querySelectorAll('[data-mm-card-gallery]')].find((g) => {
      try { return JSON.parse(g.getAttribute('data-mm-images') || '[]').length >= 3; } catch { return false; }
    }) || document.querySelector('[data-mm-card-gallery]');
    if (!gal) return null;
    const images = JSON.parse(gal.getAttribute('data-mm-images') || '[]');
    const imgs = [...gal.querySelectorAll('img')];
    const visible = imgs.find((img) => Number(getComputedStyle(img).opacity) > 0.95)
      || imgs.find((img) => img.classList.contains('is-active'))
      || imgs[0];
    const idx = parseInt(gal.getAttribute('data-mm-gallery-index') || '0', 10) || 0;
    const src = String((visible && (visible.currentSrc || visible.src)) || '').split('?')[0];
    const want = String((images[idx] && images[idx].src) || '').split('?')[0];
    const dots = [...gal.querySelectorAll('.mm-card-media__dot')].map((d) => d.classList.contains('is-active'));
    return {
      index: String(idx),
      manual: gal.getAttribute('data-mm-gallery-manual'),
      swipeBlock: gal.getAttribute('data-mm-swipe-block'),
      count: images.length,
      fading: imgs.filter((img) => img.classList.contains('is-fading')).length,
      active: imgs.filter((img) => img.classList.contains('is-active')).length,
      visible: imgs.filter((img) => Number(getComputedStyle(img).opacity) > 0.95).length,
      srcMatch: !want || src.indexOf(want.replace(/^https?:/, '')) !== -1 || want.indexOf(src.replace(/^https?:/, '')) !== -1,
      alt: visible ? visible.getAttribute('alt') : '',
      wantAlt: images[idx] ? images[idx].alt : '',
      hidden: visible ? visible.getAttribute('aria-hidden') : null,
      georgian: /[\u10A0-\u10FF]/.test((visible && visible.getAttribute('alt')) || ''),
      dots,
      dotOk: !dots.length || (dots.filter(Boolean).length === 1 && dots[idx] === true),
    };
  });
}

function consistent(s) {
  return !!(s && s.active <= 1 && s.visible === 1 && s.fading === 0 && s.srcMatch && s.alt === s.wantAlt && s.hidden !== 'true' && s.georgian && s.dotOk);
}

async function waitFadeStart(page) {
  for (let i = 0; i < 50; i += 1) {
    const s = await snap(page);
    if (s && (s.fading > 0 || s.index !== '0')) return s;
    await sleep(40);
  }
  return snap(page);
}

async function settled(extra = 0) {
  await sleep(DELAY_MS + 280 + 350 + extra);
}

function swipe(page, dir = -1) {
  return page.evaluate((direction) => {
    const gal = document.querySelector('[data-mm-card-gallery]');
    gal.scrollIntoView({ block: 'center' });
    const r = gal.getBoundingClientRect();
    const target = gal.querySelector('img') || gal;
    const mk = (x, y) => new Touch({ identifier: 1, target, clientX: x, clientY: y, pageX: x, pageY: y });
    const y = r.top + r.height / 2;
    const startX = direction < 0 ? r.left + 120 : r.left + 30;
    const endX = direction < 0 ? r.left + 30 : r.left + 120;
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [mk(startX, y)], changedTouches: [mk(startX, y)] }));
    target.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [mk(endX, y)], changedTouches: [mk(endX, y)] }));
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], changedTouches: [mk(endX, y)] }));
  }, dir);
}

const results = { tests: {}, evidence: {}, delayMs: DELAY_MS, localJs: Boolean(LOCAL_JS) };
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--hide-scrollbars', '--no-sandbox'],
});

try {
  {
    const { page, gallery } = await open(browser, { delay: true });
    await gallery.evaluate((gal) => {
      gal.querySelector('[data-mm-gallery-next]').click();
      gal.querySelector('[data-mm-gallery-next]').click();
    });
    await settled(400);
    const after = await snap(page);
    results.evidence.A01 = after;
    results.tests.A01 = after.index === '2' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page, gallery } = await open(browser, { delay: true });
    await gallery.hover();
    await sleep(40);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    await page.mouse.move(4, 4);
    await settled(400);
    const after = await snap(page);
    results.evidence.A02 = after;
    results.tests.A02 = after.manual === '1' && after.index !== '0' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page, gallery } = await open(browser);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    const mid = await waitFadeStart(page);
    await sleep(80);
    await page.evaluate(() => {
      const gal = [...document.querySelectorAll('[data-mm-card-gallery]')].find((g) => JSON.parse(g.getAttribute('data-mm-images') || '[]').length >= 3);
      const list = JSON.parse(gal.getAttribute('data-mm-images'));
      list[2].src = 'https://motherandme.ge/cdn/shop/files/mm-mot004-ko02-missing.png';
      list[2].srcset = '';
      gal.setAttribute('data-mm-images', JSON.stringify(list));
      gal.querySelector('[data-mm-gallery-next]').click();
    });
    await sleep(900);
    const after = await snap(page);
    results.evidence.A03 = { mid, after };
    results.tests.A03 = after.index === '1' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page, gallery } = await open(browser);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    await waitFadeStart(page);
    await sleep(80);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-prev]').click());
    await sleep(900);
    const after = await snap(page);
    results.evidence.A04 = after;
    results.tests.A04 = after.index === '0' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page, gallery } = await open(browser);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    await waitFadeStart(page);
    await sleep(70);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    await sleep(900);
    const after = await snap(page);
    results.evidence.A05 = after;
    results.tests.A05 = after.index === '2' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page, gallery, control } = await open(browser);
    const images = await gallery.evaluate((gal) => JSON.parse(gal.getAttribute('data-mm-images')));
    const bNeedle = images[1].src.split('?')[0].split('/').pop();
    const cNeedle = images[2].src.split('?')[0].split('/').pop();
    control.delayNeedles[bNeedle] = 900;
    control.delayNeedles[cNeedle] = 80;
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    await sleep(30);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    await sleep(1600);
    const after = await snap(page);
    results.evidence.A06 = { after, bNeedle, cNeedle };
    results.tests.A06 = after.index === '2' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page, gallery } = await open(browser);
    await gallery.hover();
    await waitFadeStart(page);
    await sleep(80);
    await page.mouse.move(4, 4);
    await sleep(700);
    const after = await snap(page);
    results.evidence.A07 = after;
    results.tests.A07 = after.index === '0' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 390, delay: true });
    await swipe(page, -1);
    await page.evaluate(() => document.querySelector('[data-mm-card-gallery] [data-mm-gallery-next]').click());
    await settled(500);
    const after = await snap(page);
    results.evidence.A08 = after;
    results.tests.A08 = after.swipeBlock !== '1' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 390, delay: true });
    await swipe(page, -1);
    await sleep(80);
    await swipe(page, -1);
    await sleep(120);
    const mid = await snap(page);
    await settled(500);
    const after = await snap(page);
    results.evidence.A09 = { mid, after };
    results.tests.A09 = after.swipeBlock !== '1' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 390 });
    await page.evaluate(() => {
      const gal = document.querySelector('[data-mm-card-gallery]');
      const list = JSON.parse(gal.getAttribute('data-mm-images'));
      if (list[1]) {
        list[1].src = 'https://motherandme.ge/cdn/shop/files/mm-mot004-ko02-missing.png';
        list[1].srcset = '';
        gal.setAttribute('data-mm-images', JSON.stringify(list));
      }
    });
    await swipe(page, -1);
    await page.evaluate(() => {
      const gal = document.querySelector('[data-mm-card-gallery]');
      const target = gal.querySelector('img') || gal;
      target.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true, cancelable: true, touches: [], changedTouches: [] }));
    });
    await sleep(900);
    const after = await snap(page);
    results.evidence.A10 = after;
    results.tests.A10 = after.swipeBlock !== '1' && after.index === '0' && consistent(after) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 390 });
    await swipe(page, -1);
    await sleep(700);
    const blocked = await page.evaluate(() => document.querySelector('[data-mm-card-gallery]').getAttribute('data-mm-swipe-block'));
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null),
      page.evaluate(() => {
        const link = document.querySelector('[data-mm-card-gallery] a.mm-card-media__link, [data-mm-card-gallery] a.card-link');
        if (link) link.click();
      }),
    ]);
    const path = await page.evaluate(() => location.pathname);
    results.evidence.A11 = { blockedAfterWait: blocked, path };
    results.tests.A11 = blocked !== '1' && /\/products\//.test(path) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page, gallery } = await open(browser, { reduced: true });
    await gallery.hover();
    await sleep(700);
    const hover = await snap(page);
    await page.focus('[data-mm-card-gallery] [data-mm-gallery-next]');
    const focused = await page.evaluate(() => document.activeElement && document.activeElement.hasAttribute('data-mm-gallery-next'));
    await page.keyboard.press('Enter');
    await sleep(400);
    const keyed = await snap(page);
    const durations = await gallery.evaluate((gal) => [...gal.querySelectorAll('img')].map((img) => getComputedStyle(img).transitionDuration));
    results.evidence.A12 = { hover, keyed, focused, durations };
    results.tests.A12 = hover.index === '1' && keyed.manual === '1' && focused && durations.every((d) => d === '0s') && consistent(keyed) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page, gallery } = await open(browser);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    await sleep(700);
    const one = await snap(page);
    await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
    await sleep(700);
    const two = await snap(page);
    results.evidence.A13 = { one, two };
    results.tests.A13 = consistent(one) && consistent(two) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const pages = {};
    for (const path of ['/', '/collections/all']) {
      const { page, gallery } = await open(browser, { path });
      await gallery.evaluate((gal) => gal.querySelector('[data-mm-gallery-next]').click());
      await sleep(700);
      pages[path] = await gallery.evaluate((gal) => {
        const images = JSON.parse(gal.getAttribute('data-mm-images') || '[]');
        const imgs = [...gal.querySelectorAll('img')];
        const visible = imgs.find((img) => Number(getComputedStyle(img).opacity) > 0.95);
        const idx = parseInt(gal.getAttribute('data-mm-gallery-index') || '0', 10) || 0;
        const src = String((visible && (visible.currentSrc || visible.src)) || '').split('?')[0];
        const want = String((images[idx] && images[idx].src) || '').split('?')[0];
        return {
          index: String(idx),
          visible: imgs.filter((img) => Number(getComputedStyle(img).opacity) > 0.95).length,
          srcMatch: !want || src.indexOf(want.replace(/^https?:/, '')) !== -1 || want.indexOf(src.replace(/^https?:/, '')) !== -1,
        };
      });
      await page.close();
    }
    results.evidence.A14 = pages;
    results.tests.A14 = Object.values(pages).every((p) => p.index === '1' && p.visible === 1 && p.srcMatch) ? 'PASS' : 'FAIL';
  }

  {
    const { page, errors } = await open(browser, { width: 390 });
    const mot = await page.evaluate(() => {
      const capsule = document.querySelector('.header-mobile.mm-float-header .mm-float-header__capsule');
      return {
        frost: capsule ? (getComputedStyle(capsule).backdropFilter || getComputedStyle(capsule).webkitBackdropFilter) : null,
        toolbar: document.querySelectorAll('.halo-sticky-toolbar-mobile .bottom-bar--list > .list-item').length,
        icons: document.querySelectorAll('svg.mm-icon').length,
      };
    });
    results.evidence.A15 = { ...mot, errors: errors.filter((e) => !/\$ is not defined/.test(e)) };
    results.tests.A15 = /blur/.test(mot.frost || '') && mot.toolbar === 6 && mot.icons > 0 ? 'PASS' : 'FAIL';
    await page.close();
  }
} finally {
  await browser.close();
}

const failed = Object.entries(results.tests).filter(([, v]) => v !== 'PASS');
results.summary = failed.length ? 'FAIL' : 'PASS';
const outPath = process.env.MM_TEST_OUT || path.join(ROOT, 'tests/mm-product-card-gallery.last.json');
fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
