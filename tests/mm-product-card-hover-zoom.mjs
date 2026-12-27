#!/usr/bin/env node
/**
 * MOT-005 product image hover zoom tests.
 *
 *   node tests/mm-product-card-hover-zoom.mjs
 *   MM_CARD_CSS=assets/mm-product-card.css node tests/mm-product-card-hover-zoom.mjs
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STORE = process.env.MM_STORE || 'https://motherandme.ge';
const LOCAL_CSS = process.env.MM_CARD_CSS
  ? fs.readFileSync(path.resolve(ROOT, process.env.MM_CARD_CSS), 'utf8')
  : '';
const LOCAL_SEARCH_CSS = process.env.MM_SEARCH_CSS
  ? fs.readFileSync(path.resolve(ROOT, process.env.MM_SEARCH_CSS), 'utf8')
  : '';
const LOCAL_JS = process.env.MM_GALLERY_JS
  ? fs.readFileSync(path.resolve(ROOT, process.env.MM_GALLERY_JS), 'utf8')
  : '';
const CHROME = process.env.MM_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function loadPuppeteer() {
  for (const id of ['puppeteer-core', '/tmp/mot001-npm/node_modules/puppeteer-core', '/tmp/mm015-puppeteer/node_modules/puppeteer-core']) {
    try { return require(id); } catch {}
  }
  throw new Error('puppeteer-core not found');
}

const puppeteer = loadPuppeteer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(browser, { path: pathname = '/', width = 1440, reduced = false, touch = false } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setViewport({
    width,
    height: width >= 1025 ? 1080 : 844,
    isMobile: touch || width < 1025,
    hasTouch: touch || width < 1025,
  });
  if (LOCAL_CSS || LOCAL_JS || LOCAL_SEARCH_CSS) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();
      if (LOCAL_CSS && url.includes('mm-product-card.css')) {
        req.respond({ status: 200, contentType: 'text/css', body: LOCAL_CSS }).catch(() => {});
        return;
      }
      if (LOCAL_SEARCH_CSS && url.includes('mm-search-results.css')) {
        req.respond({ status: 200, contentType: 'text/css', body: LOCAL_SEARCH_CSS }).catch(() => {});
        return;
      }
      if (LOCAL_JS && url.includes('mm-product-card.js')) {
        req.respond({ status: 200, contentType: 'application/javascript', body: LOCAL_JS }).catch(() => {});
        return;
      }
      req.continue().catch(() => {});
    });
  }
  const url = new URL(pathname, STORE);
  await page.goto(url.toString(), { waitUntil: 'networkidle2', timeout: 55000 });
  await sleep(700);
  return { page, errors };
}

function pickCard() {
  return `(() => {
    const cards = [...document.querySelectorAll('.mm-product-card, .mm-collection-card')];
    const card = cards.find((c) => c.querySelector('.mm-card-media img')) || cards[0];
    if (!card) return null;
    card.scrollIntoView({ block: 'center' });
    return true;
  })()`;
}

async function measure(page, selectorHint = '') {
  return page.evaluate((hint) => {
    const cards = [...document.querySelectorAll('.mm-product-card, .mm-collection-card')];
    const card = (hint && document.querySelector(hint))
      || document.querySelector('[data-mm-zoom-card]')
      || cards.find((c) => c.querySelector('.mm-card-media img'))
      || cards[0];
    if (!card) return null;
    const media = card.querySelector('.mm-card-media');
    const imgs = [...media.querySelectorAll('img')];
    const visible = imgs.find((img) => Number(getComputedStyle(img).opacity) > 0.95)
      || imgs.find((img) => img.classList.contains('is-active'))
      || imgs[0];
    const cs = getComputedStyle(visible);
    const scaleRaw = String(cs.scale && cs.scale !== 'none' ? cs.scale : '');
    let scaleNum = parseFloat((scaleRaw || '1').split(' ')[0]) || 1;
    const matrix = String(cs.transform || '').match(/matrix\(([^)]+)\)/);
    if (matrix) scaleNum = parseFloat(matrix[1].split(',')[0]) || scaleNum;
    const mediaBox = media.getBoundingClientRect();
    const imgBox = visible.getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    const mediaCx = mediaBox.left + mediaBox.width / 2;
    const mediaCy = mediaBox.top + mediaBox.height / 2;
    const imgCx = imgBox.left + imgBox.width / 2;
    const imgCy = imgBox.top + imgBox.height / 2;
    const layers = imgs.filter((img) => img.classList.contains('mm-card-media__layer') || imgs.length === 1);
    const layerScales = (layers.length ? layers : imgs).map((img) => {
      const m = String(getComputedStyle(img).transform || '').match(/matrix\(([^)]+)\)/);
      return m ? (parseFloat(m[1].split(',')[0]) || 1) : 1;
    });
    const wishlist = card.querySelector('.mm-card-wishlist');
    const atc = card.querySelector('[data-mm-add-to-cart], .mm-card-atc__btn');
    const nav = card.querySelector('[data-mm-gallery-next]');
    return {
      scale: scaleNum,
      scaleRaw,
      transform: cs.transform,
      origin: cs.transformOrigin,
      objectFit: cs.objectFit,
      opacityDuration: cs.transitionDuration,
      opacityProperty: cs.transitionProperty,
      layerScales,
      layersEqual: layerScales.every((s) => Math.abs(s - layerScales[0]) < 0.005),
      centered: Math.abs(imgCx - mediaCx) <= 2.5 && Math.abs(imgCy - mediaCy) <= 2.5,
      overflowX: imgBox.left < mediaBox.left - 1 || imgBox.right > mediaBox.right + 1,
      overflowY: imgBox.top < mediaBox.top - 1 || imgBox.bottom > mediaBox.bottom + 1,
      cardW: Math.round(cardBox.width),
      cardH: Math.round(cardBox.height),
      mediaW: Math.round(mediaBox.width),
      mediaH: Math.round(mediaBox.height),
      alt: visible.getAttribute('alt') || '',
      georgian: /[\u10A0-\u10FF]/.test(visible.getAttribute('alt') || ''),
      wishlistScale: wishlist ? getComputedStyle(wishlist).scale : null,
      atcScale: atc ? getComputedStyle(atc).scale : null,
      navScale: nav ? getComputedStyle(nav).transform : null,
      count: (() => {
        try { return JSON.parse(media.getAttribute('data-mm-images') || '[]').length || 1; } catch { return 1; }
      })(),
    };
  }, selectorHint);
}

async function markCard(page, mode = 'any') {
  return page.evaluate((want) => {
    const cards = [...document.querySelectorAll('.mm-product-card, .mm-collection-card')];
    const card = cards.find((c) => {
      const media = c.querySelector('.mm-card-media');
      if (!media || !media.querySelector('img')) return false;
      let n = 1;
      try { n = JSON.parse(media.getAttribute('data-mm-images') || '[]').length || 1; } catch {}
      if (want === 'single') return n < 2;
      if (want === 'gallery') return n >= 2;
      return true;
    });
    if (!card) return false;
    document.querySelectorAll('[data-mm-zoom-card]').forEach((el) => el.removeAttribute('data-mm-zoom-card'));
    card.setAttribute('data-mm-zoom-card', '1');
    card.scrollIntoView({ block: 'center' });
    return true;
  }, mode);
}

async function hoverMedia(page) {
  const box = await page.evaluate(() => {
    const card = document.querySelector('[data-mm-zoom-card]')
      || [...document.querySelectorAll('.mm-product-card, .mm-collection-card')].find((c) => c.querySelector('.mm-card-media img'));
    const media = card.querySelector('.mm-card-media');
    media.scrollIntoView({ block: 'center' });
    const r = media.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(box.x, box.y);
}

const results = { tests: {}, evidence: {}, localCss: Boolean(LOCAL_CSS) };
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--hide-scrollbars', '--no-sandbox'],
});

try {
  {
    const { page } = await open(browser, { width: 1440 });
    await markCard(page, 'any');
    await sleep(80);
    const rest = await measure(page);
    results.evidence.A01 = rest;
    results.tests.A01 = rest && Math.abs(rest.scale - 1) < 0.01 ? 'PASS' : 'FAIL';

    await hoverMedia(page);
    const samples = [];
    for (let i = 0; i < 8; i += 1) {
      samples.push(await measure(page));
      await sleep(40);
    }
    await sleep(360);
    const hover = await measure(page);
    results.evidence.A02 = hover;
    results.tests.A02 = hover && Math.abs(hover.scale - 1.06) < 0.015 ? 'PASS' : 'FAIL';
    const mid = samples.filter((s) => s && s.scale > 1.005 && s.scale < 1.055);
    results.evidence.A03 = { samples: samples.map((s) => s && s.scale), mid: mid.length };
    results.tests.A03 = mid.length >= 1 ? 'PASS' : 'FAIL';

    results.evidence.A05 = hover;
    results.tests.A05 = hover && hover.centered && /matrix/.test(hover.transform) ? 'PASS' : 'FAIL';
    results.evidence.A06 = hover;
    results.tests.A06 = hover && hover.objectFit === 'contain' && !hover.overflowX && !hover.overflowY ? 'PASS' : 'FAIL';
    results.evidence.A07 = { rest: { w: rest.cardW, h: rest.cardH, mw: rest.mediaW, mh: rest.mediaH }, hover: { w: hover.cardW, h: hover.cardH, mw: hover.mediaW, mh: hover.mediaH } };
    results.tests.A07 = rest.cardW === hover.cardW && rest.cardH === hover.cardH && rest.mediaW === hover.mediaW && rest.mediaH === hover.mediaH ? 'PASS' : 'FAIL';

    await page.mouse.move(4, 4);
    await sleep(400);
    const left = await measure(page);
    results.evidence.A04 = left;
    results.tests.A04 = left && Math.abs(left.scale - 1) < 0.01 ? 'PASS' : 'FAIL';

    const controls = hover;
    results.evidence.A13_scale = {
      wishlist: controls.wishlistScale,
      atc: controls.atcScale,
    };
    results.tests.A13 = (!controls.wishlistScale || controls.wishlistScale === 'none' || controls.wishlistScale === '1')
      && (!controls.atcScale || controls.atcScale === 'none' || controls.atcScale === '1') ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 1440 });
    const single = await page.evaluate(() => {
      const card = [...document.querySelectorAll('.mm-product-card, .mm-collection-card')].find((c) => {
        const media = c.querySelector('.mm-card-media');
        if (!media || !media.querySelector('img')) return false;
        try { return JSON.parse(media.getAttribute('data-mm-images') || '[]').length < 2; } catch { return !media.hasAttribute('data-mm-card-gallery'); }
      });
      if (!card) return false;
      card.setAttribute('data-mm-zoom-single', '1');
      card.scrollIntoView({ block: 'center' });
      return true;
    });
    if (!single) {
      results.tests.A08 = 'BLOCKED';
    } else {
      await hoverMedia(page);
      await sleep(380);
      const hover = await measure(page, '[data-mm-zoom-single]');
      results.evidence.A08 = hover;
      results.tests.A08 = hover && Math.abs(hover.scale - 1.06) < 0.015 && hover.centered ? 'PASS' : 'FAIL';
    }
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 1440 });
    await markCard(page, 'gallery');
    await hoverMedia(page);
    await sleep(200);
    await page.evaluate(() => {
      const gal = document.querySelector('[data-mm-zoom-card][data-mm-card-gallery], [data-mm-zoom-card] [data-mm-card-gallery]');
      if (gal) gal.querySelector('[data-mm-gallery-next]')?.click();
    });
    await sleep(80);
    const mid = await measure(page);
    await sleep(400);
    const after = await measure(page);
    results.evidence.A09 = after;
    results.tests.A09 = after && after.count >= 2 && Math.abs(after.scale - 1.06) < 0.02 && after.layersEqual ? 'PASS' : 'FAIL';
    results.evidence.A10 = { mid, after };
    results.tests.A10 = mid && after && mid.layersEqual && after.layersEqual && after.centered ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 1440 });
    await markCard(page, 'gallery');
    await hoverMedia(page);
    await page.evaluate(() => {
      const gal = document.querySelector('[data-mm-zoom-card][data-mm-card-gallery], [data-mm-zoom-card] [data-mm-card-gallery]');
      if (!gal) return;
      gal.querySelector('[data-mm-gallery-next]')?.click();
      gal.querySelector('[data-mm-gallery-next]')?.click();
    });
    await sleep(900);
    const after = await measure(page);
    results.evidence.A11 = after;
    results.tests.A11 = after && Math.abs(after.scale - 1.06) < 0.02 && after.layersEqual && after.centered ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 1440 });
    await markCard(page, 'gallery');
    await hoverMedia(page);
    await sleep(200);
    const clicked = await page.evaluate(() => {
      const gal = document.querySelector('[data-mm-zoom-card][data-mm-card-gallery], [data-mm-zoom-card] [data-mm-card-gallery]');
      const next = gal && gal.querySelector('[data-mm-gallery-next]');
      if (!next) return { gallery: false };
      next.click();
      return { gallery: true, index: gal.getAttribute('data-mm-gallery-index') };
    });
    await sleep(500);
    const afterNav = await measure(page);
    const href = await page.evaluate(() => {
      const link = document.querySelector('.mm-card-media a.mm-card-media__link, .mm-card-media a.card-link');
      return link ? link.getAttribute('href') : '';
    });
    results.evidence.A12 = { clicked, afterNav, href };
    results.tests.A12 = clicked.gallery && afterNav && /\/products\//.test(href) ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 1440 });
    const atc = await page.evaluate(async () => {
      const btn = document.querySelector('[data-mm-add-to-cart]');
      if (!btn) return { found: false };
      btn.click();
      await new Promise((r) => setTimeout(r, 1200));
      return {
        found: true,
        busy: btn.getAttribute('aria-busy'),
        success: btn.classList.contains('is-success') || btn.classList.contains('is-loading') || btn.disabled,
        label: (btn.textContent || '').trim(),
      };
    });
    const wish = await page.evaluate(() => {
      const btn = document.querySelector('.mm-card-wishlist');
      const share = document.querySelector('.mm-card-share');
      return { wish: Boolean(btn), share: Boolean(share) };
    });
    results.evidence.A13 = { atc, wish };
    results.tests.A13 = results.tests.A13 === 'PASS' && atc.found && wish.wish ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 390, touch: true });
    await markCard(page, 'any');
    const rest = await measure(page);
    await page.evaluate(() => {
      const media = document.querySelector('.mm-card-media');
      media.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    await sleep(360);
    const after = await measure(page);
    results.evidence.A14 = { rest, after };
    results.tests.A14 = rest && after && Math.abs(after.scale - 1) < 0.01 ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 1440, reduced: true });
    await markCard(page, 'any');
    await hoverMedia(page);
    await sleep(360);
    const hover = await measure(page);
    results.evidence.A15 = hover;
    results.tests.A15 = hover && Math.abs(hover.scale - 1) < 0.01 ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const { page } = await open(browser, { width: 1440 });
    await markCard(page, 'gallery');
    await hoverMedia(page);
    await sleep(220);
    await page.evaluate(() => {
      const gal = document.querySelector('[data-mm-zoom-card][data-mm-card-gallery], [data-mm-zoom-card] [data-mm-card-gallery]');
      const next = gal && gal.querySelector('[data-mm-gallery-next]');
      if (next) next.focus();
    });
    const focused = await page.evaluate(() => {
      const el = document.activeElement;
      const card = document.querySelector('[data-mm-zoom-card]');
      return {
        next: Boolean(el && el.hasAttribute('data-mm-gallery-next')),
        outline: el ? getComputedStyle(el).outlineStyle : '',
        alt: ((card && card.querySelector('.mm-card-media img.is-active, .mm-card-media img')) || {}).alt || '',
      };
    });
    await page.keyboard.press('Enter');
    await sleep(450);
    const after = await measure(page);
    results.evidence.A16 = { focused, after };
    results.tests.A16 = focused.next && /[\u10A0-\u10FF]/.test(focused.alt) && after ? 'PASS' : 'FAIL';
    await page.close();
  }

  {
    const pages = {};
    for (const pathName of ['/', '/collections/all', '/search?q=baby']) {
      const { page, errors } = await open(browser, { path: pathName, width: 1440 });
      await markCard(page, 'any');
      await hoverMedia(page);
      await sleep(380);
      const hover = await measure(page);
      pages[pathName] = { hover, errors: errors.filter((e) => !/\$ is not defined/.test(e)) };
      await page.close();
    }
    results.evidence.A19 = pages;
    results.tests.A19 = Object.values(pages).every((p) => p.hover && Math.abs(p.hover.scale - 1.06) < 0.02 && p.hover.centered) ? 'PASS' : 'FAIL';
    results.tests.A17 = Object.values(pages).every((p) => p.errors.length === 0) ? 'PASS' : 'FAIL';
    results.evidence.A17 = Object.fromEntries(Object.entries(pages).map(([k, v]) => [k, v.errors]));
  }

  {
    const widths = [320, 390, 768, 1024, 1440, 1920];
    const rows = {};
    for (const width of widths) {
      const { page } = await open(browser, { width, touch: width < 1025 });
      await markCard(page, 'any');
      const rest = await measure(page);
      if (width >= 1025) {
        await hoverMedia(page);
        await sleep(380);
      }
      const after = await measure(page);
      rows[width] = { rest: rest && rest.scale, after: after && after.scale, centered: after && after.centered };
      await page.close();
    }
    results.evidence.responsive = rows;
    results.tests.A14 = results.tests.A14 === 'PASS'
      && [320, 390, 768, 1024].every((w) => rows[w] && Math.abs(rows[w].after - 1) < 0.01)
      ? 'PASS' : results.tests.A14;
    results.tests.A02 = results.tests.A02 === 'PASS'
      && [1440, 1920].every((w) => rows[w] && Math.abs(rows[w].after - 1.06) < 0.02)
      ? 'PASS' : 'FAIL';
  }

  {
    const { page, errors } = await open(browser, { width: 390, touch: true });
    const mot = await page.evaluate(() => {
      const capsule = document.querySelector('.header-mobile.mm-float-header .mm-float-header__capsule');
      return {
        frost: capsule ? (getComputedStyle(capsule).backdropFilter || getComputedStyle(capsule).webkitBackdropFilter) : null,
        toolbar: document.querySelectorAll('.halo-sticky-toolbar-mobile .bottom-bar--list > .list-item').length,
        icons: document.querySelectorAll('svg.mm-icon').length,
      };
    });
    results.evidence.A18 = { ...mot, errors: errors.filter((e) => !/\$ is not defined/.test(e)) };
    results.tests.A18 = /blur/.test(mot.frost || '') && mot.toolbar === 6 && mot.icons > 0 ? 'PASS' : 'FAIL';
    await page.close();
  }
} finally {
  await browser.close();
}

const failed = Object.entries(results.tests).filter(([, v]) => v !== 'PASS' && v !== 'BLOCKED');
results.summary = failed.length ? 'FAIL' : 'PASS';
const outPath = process.env.MM_TEST_OUT || path.join(ROOT, 'tests/mm-product-card-hover-zoom.last.json');
fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
