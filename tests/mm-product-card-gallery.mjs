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
const SUITE = process.env.MM_SUITE || 'all';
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

async function open(browser, { path = '/', width = 1440, delay = false, reduced = false, failNeedle = '', count = 3 } = {}) {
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
    const later = (ms) => {
      setTimeout(() => {
        if (control.failNeedle && url.includes(control.failNeedle)) req.abort().catch(() => {});
        else req.continue().catch(() => {});
      }, ms);
    };
    if (extra) {
      later(control.delayNeedles[extra]);
      return;
    }
    if (control.delay && isCdnImage(url)) {
      later(DELAY_MS);
      return;
    }
    req.continue().catch(() => {});
  });
  await page.goto(pageUrl(path), { waitUntil: 'networkidle2', timeout: 55000 });
  await sleep(700);
  control.delay = delay;
  const handle = await page.evaluateHandle((want) => {
    const match = [...document.querySelectorAll('[data-mm-card-gallery]')].find((g) => {
      try {
        const n = JSON.parse(g.getAttribute('data-mm-images') || '[]').length;
        return want ? n === want : n >= 3;
      } catch { return false; }
    });
    return match || [...document.querySelectorAll('[data-mm-card-gallery]')].find((g) => {
      try { return JSON.parse(g.getAttribute('data-mm-images') || '[]').length >= 3; } catch { return false; }
    }) || document.querySelector('[data-mm-card-gallery]');
  }, count);
  const gallery = handle.asElement();
  if (gallery) await gallery.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await sleep(120);
  return { page, gallery, errors, control };
}

async function snap(page, count = 0) {
  return page.evaluate((want) => {
    const gal = [...document.querySelectorAll('[data-mm-card-gallery]')].find((g) => {
      try {
        const n = JSON.parse(g.getAttribute('data-mm-images') || '[]').length;
        return want ? n === want : n >= 3;
      } catch { return false; }
    }) || document.querySelector('[data-mm-card-gallery]');
    if (!gal) return null;
    const images = JSON.parse(gal.getAttribute('data-mm-images') || '[]');
    const imgs = [...gal.querySelectorAll('img')];
    const visible = imgs.find((img) => Number(getComputedStyle(img).opacity) > 0.95)
      || imgs.find((img) => img.classList.contains('is-active'))
      || imgs[0];
    const idx = parseInt(gal.getAttribute('data-mm-gallery-index') || '0', 10) || 0;
    const src = String((visible && (visible.currentSrc || visible.src)) || '').split('?')[0];
    const wantSrc = String((images[idx] && images[idx].src) || '').split('?')[0];
    const dots = [...gal.querySelectorAll('.mm-card-media__dot')].map((d) => d.classList.contains('is-active'));
    const statusEl = gal.querySelector('[data-mm-gallery-status]');
    const status = statusEl ? String(statusEl.textContent || '').trim() : '';
    const photo = gal._mmPhoto || {};
    return {
      index: String(idx),
      manual: gal.getAttribute('data-mm-gallery-manual'),
      swipeBlock: gal.getAttribute('data-mm-swipe-block'),
      count: images.length,
      fading: imgs.filter((img) => img.classList.contains('is-fading')).length,
      active: imgs.filter((img) => img.classList.contains('is-active')).length,
      visible: imgs.filter((img) => Number(getComputedStyle(img).opacity) > 0.95).length,
      srcMatch: !wantSrc || src.indexOf(wantSrc.replace(/^https?:/, '')) !== -1 || wantSrc.indexOf(src.replace(/^https?:/, '')) !== -1,
      alt: visible ? visible.getAttribute('alt') : '',
      wantAlt: images[idx] ? images[idx].alt : '',
      hidden: visible ? visible.getAttribute('aria-hidden') : null,
      georgian: /[\u10A0-\u10FF]/.test((visible && visible.getAttribute('alt')) || ''),
      dots,
      dotOk: !dots.length || (dots.filter(Boolean).length === 1 && dots[idx] === true),
      status,
      statusOk: !status || status === (idx + 1) + ' / ' + images.length,
      pending: !!photo.pending,
      fadeTimer: photo.fadeTimer || 0,
      timerOk: !photo.fadeTimer,
    };
  }, count);
}

function consistent(s) {
  return !!(s && s.active <= 1 && s.visible === 1 && s.fading === 0 && s.srcMatch && s.alt === s.wantAlt && s.hidden !== 'true' && s.georgian && s.dotOk && s.statusOk && s.pending === false && s.timerOk);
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

function needleOf(src) {
  return String(src || '').split('?')[0].split('/').pop();
}

async function galleryImages(gallery) {
  return gallery.evaluate((gal) => JSON.parse(gal.getAttribute('data-mm-images') || '[]'));
}

async function clickNav(gallery, dir) {
  await gallery.evaluate((gal, direction) => {
    const btn = gal.querySelector(direction < 0 ? '[data-mm-gallery-prev]' : '[data-mm-gallery-next]');
    if (btn) btn.click();
  }, dir);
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
  if (SUITE !== 'ko03') {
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
  }

  if (SUITE !== 'ko02') {
    const counts = [];
    for (const n of [3, 2]) {
      let found = null;
      for (const pathName of ['/', '/collections/all']) {
        const probe = await open(browser, { path: pathName, count: n });
        const ok = probe.gallery && (await probe.gallery.evaluate((gal, want) => {
          try { return JSON.parse(gal.getAttribute('data-mm-images') || '[]').length === want; } catch { return false; }
        }, n));
        await probe.page.close();
        if (ok) { found = pathName; break; }
      }
      counts.push({ n, path: found });
    }
    results.evidence.KO03_A07_targets = counts;

    for (const target of counts) {
      const n = target.n;
      const tag = 'C' + n;
      if (!target.path) {
        for (const id of ['A01', 'A02', 'A03', 'A04', 'A05', 'A06']) {
          results.tests['KO03_' + tag + '_' + id] = 'BLOCKED';
        }
        continue;
      }
      const pathName = target.path;

      {
        const { page, gallery, control } = await open(browser, { path: pathName, count: n });
        const images = await galleryImages(gallery);
        control.delayNeedles[needleOf(images[1].src)] = 900;
        await clickNav(gallery, 1);
        await sleep(40);
        await clickNav(gallery, -1);
        await sleep(1600);
        const after = await snap(page, n);
        results.evidence['KO03_' + tag + '_A01'] = after;
        results.tests['KO03_' + tag + '_A01'] = after.index === '0' && consistent(after) ? 'PASS' : 'FAIL';
        await page.close();
      }

      {
        const { page, gallery, control } = await open(browser, { path: pathName, count: n });
        const images = await galleryImages(gallery);
        if (images[1]) control.delayNeedles[needleOf(images[1].src)] = 900;
        if (images[2]) control.delayNeedles[needleOf(images[2].src)] = 900;
        await clickNav(gallery, 1);
        await sleep(30);
        await clickNav(gallery, 1);
        await sleep(30);
        if (n > 2) {
          await clickNav(gallery, 1);
          await sleep(30);
        }
        await sleep(1800);
        const after = await snap(page, n);
        results.evidence['KO03_' + tag + '_A02'] = after;
        results.tests['KO03_' + tag + '_A02'] = after.index === '0' && consistent(after) ? 'PASS' : 'FAIL';
        await page.close();
      }

      {
        const { page, gallery, control } = await open(browser, { path: pathName, count: n });
        const images = await galleryImages(gallery);
        const bNeedle = needleOf(images[1].src);
        control.delayNeedles[bNeedle] = 800;
        await clickNav(gallery, 1);
        await sleep(40);
        await clickNav(gallery, -1);
        control.failNeedle = bNeedle;
        await sleep(1600);
        const after = await snap(page, n);
        results.evidence['KO03_' + tag + '_A03'] = after;
        results.tests['KO03_' + tag + '_A03'] = after.index === '0' && consistent(after) ? 'PASS' : 'FAIL';
        await page.close();
      }

      {
        const { page, gallery, control } = await open(browser, { path: pathName, count: n });
        const images = await galleryImages(gallery);
        const dest = n > 2 ? 2 : 1;
        control.delayNeedles[needleOf(images[1].src)] = 900;
        if (n > 2 && images[2]) control.delayNeedles[needleOf(images[2].src)] = 80;
        await clickNav(gallery, 1);
        await sleep(30);
        if (n > 2) await clickNav(gallery, 1);
        await sleep(1700);
        const after = await snap(page, n);
        results.evidence['KO03_' + tag + '_A04'] = after;
        results.tests['KO03_' + tag + '_A04'] = after.index === String(dest) && consistent(after) ? 'PASS' : 'FAIL';
        await page.close();
      }

      {
        const { page, gallery, control } = await open(browser, { path: pathName, count: n, delay: true });
        const seq = [1, 1, -1, 1, -1, -1, 1, 1, 1, -1, 1, -1];
        let expected = 0;
        for (const dir of seq) {
          await clickNav(gallery, dir);
          expected = (expected + dir + n) % n;
          await sleep(35);
        }
        await settled(700);
        const after = await snap(page, n);
        results.evidence['KO03_' + tag + '_A05'] = { after, expected };
        results.tests['KO03_' + tag + '_A05'] = after.index === String(expected) && consistent(after) ? 'PASS' : 'FAIL';
        await page.close();
      }

      {
        const { page, gallery, control } = await open(browser, { path: pathName, count: n, width: 390 });
        const images = await galleryImages(gallery);
        control.delayNeedles[needleOf(images[1].src)] = 900;
        await page.evaluate((want) => {
          const gal = [...document.querySelectorAll('[data-mm-card-gallery]')].find((g) => {
            try { return JSON.parse(g.getAttribute('data-mm-images') || '[]').length === want; } catch { return false; }
          });
          gal.scrollIntoView({ block: 'center' });
          const r = gal.getBoundingClientRect();
          const targetEl = gal.querySelector('img') || gal;
          const mk = (x, y) => new Touch({ identifier: 1, target: targetEl, clientX: x, clientY: y, pageX: x, pageY: y });
          const y = r.top + r.height / 2;
          targetEl.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [mk(r.left + 120, y)], changedTouches: [mk(r.left + 120, y)] }));
          targetEl.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [mk(r.left + 30, y)], changedTouches: [mk(r.left + 30, y)] }));
          targetEl.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], changedTouches: [mk(r.left + 30, y)] }));
          gal.querySelector('[data-mm-gallery-prev]').click();
        }, n);
        await sleep(2200);
        const after = await snap(page, n);
        results.evidence['KO03_' + tag + '_A06'] = after;
        results.tests['KO03_' + tag + '_A06'] = after.index === '0' && after.swipeBlock !== '1' && consistent(after) ? 'PASS' : 'FAIL';
        await page.close();
      }
    }

    const ko03 = Object.entries(results.tests).filter(([k]) => k.startsWith('KO03_C'));
    results.tests.KO03_A07 = ko03.length && ko03.every(([, v]) => v === 'PASS') ? 'PASS' : (ko03.some(([, v]) => v === 'BLOCKED') ? 'BLOCKED' : 'FAIL');
    results.tests.KO03_A08 = SUITE === 'ko03'
      ? 'SKIP'
      : (['A01','A02','A03','A04','A05','A06','A07','A08','A09','A10','A11','A12','A13','A14','A15'].every((id) => results.tests[id] === 'PASS') ? 'PASS' : 'FAIL');
  }
} finally {
  await browser.close();
}

const failed = Object.entries(results.tests).filter(([, v]) => v !== 'PASS' && v !== 'SKIP');
results.summary = failed.length ? 'FAIL' : 'PASS';
const outPath = process.env.MM_TEST_OUT || path.join(ROOT, 'tests/mm-product-card-gallery.last.json');
fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
