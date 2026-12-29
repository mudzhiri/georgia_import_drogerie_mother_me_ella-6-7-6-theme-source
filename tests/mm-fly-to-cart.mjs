#!/usr/bin/env node
/**
 * MOT-007 fly-to-cart tests.
 *
 *   NODE_PATH=/tmp/mot007-npm/node_modules node tests/mm-fly-to-cart.mjs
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
const EVIDENCE = process.env.MM_EVIDENCE || '/tmp/mot007-evidence';
const INJECT = process.env.MM_INJECT !== '0';

function loadPuppeteer() {
  for (const id of [
    'puppeteer-core',
    '/tmp/mot007-npm/node_modules/puppeteer-core',
    '/tmp/mot001-npm/node_modules/puppeteer-core',
  ]) {
    try { return require(id); } catch {}
  }
  throw new Error('puppeteer-core not found');
}

const puppeteer = loadPuppeteer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GOTO = { waitUntil: 'domcontentloaded', timeout: 45000 };
const results = [];

async function settle(page) {
  await page.waitForSelector('body', { timeout: 15000 }).catch(() => {});
  await sleep(700);
}

function record(id, status, detail) {
  results.push({ id, status, detail });
  console.log(`${id}: ${status}${detail ? ' — ' + detail : ''}`);
}

function readLocal(rel) {
  return fs.readFileSync(path.resolve(ROOT, rel), 'utf8');
}

const LOCAL = INJECT
  ? {
      'mm-fly-to-cart.js': readLocal('assets/mm-fly-to-cart.js'),
      'mm-fly-to-cart.css': readLocal('assets/mm-fly-to-cart.css'),
      'mm-product-card.js': readLocal('assets/mm-product-card.js'),
      'theme.js': readLocal('assets/theme.js'),
    }
  : {};

async function launch() {
  return puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
}

function interceptAssets(page, extra) {
  if (!INJECT && !extra) return Promise.resolve();
  return page.setRequestInterception(true).then(() => {
    page.on('request', (req) => {
      const url = req.url();
      if (extra && extra(req) === false) return;
      if (INJECT) {
        for (const [name, body] of Object.entries(LOCAL)) {
          if (url.includes('/' + name) || url.includes(name + '?') || url.endsWith(name)) {
            req.respond({
              status: 200,
              contentType: name.endsWith('.css') ? 'text/css' : 'application/javascript',
              body,
            }).catch(() => {});
            return;
          }
        }
      }
      req.continue().catch(() => {});
    });
  });
}

async function injectFly(page) {
  if (!INJECT) return;
  const has = await page.evaluate(() => typeof window.mmFlyToCart === 'object');
  if (has) return;
  await page.addStyleTag({ content: LOCAL['mm-fly-to-cart.css'] });
  await page.addScriptTag({ content: LOCAL['mm-fly-to-cart.js'] });
}

// Observes flights only. Never wraps fetch, Shopify.addItem or the theme hooks.
async function installRecorder(page) {
  await page.evaluateOnNewDocument(() => {
    window.__flights = [];
    new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach((n) => {
      if (!n.classList || !n.classList.contains('mm-fly-to-cart-flyer')) return;
      const f = { src: n.src.split('?')[0], target: n.dataset.mmFlyTarget, miss: null, minTop: 9999 };
      window.__flights.push(f);
      const tick = () => {
        if (!n.isConnected) return;
        const r = n.getBoundingClientRect();
        const t = window.mmFlyToCart.findTarget();
        if (t && r.width) {
          const q = t.getBoundingClientRect();
          f.miss = Math.round(Math.hypot(r.left + r.width / 2 - q.left - q.width / 2, r.top + r.height / 2 - q.top - q.height / 2));
          f.minTop = Math.min(f.minTop, Math.round(r.top));
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }))).observe(document, { childList: true, subtree: true });
  });
}
const flightsOf = (page) => page.evaluate(() => window.__flights);

async function open(browser, { pathname = '/', width = 1440, height = 900, reduced = false, extra } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  await page.setViewport({ width, height, isMobile: width <= 430, hasTouch: width <= 430 });
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await interceptAssets(page, extra);
  await installRecorder(page);
  await page.goto(STORE + pathname, GOTO);
  await settle(page);
  await injectFly(page);
  await sleep(400);
  return { page, errors };
}

async function cartState(page) {
  return page.evaluate(async () => {
    let last = '';
    for (let i = 0; i < 4; i += 1) {
      const res = await fetch('/cart.js', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const text = await res.text();
      last = text.slice(0, 80);
      try {
        const cart = JSON.parse(text);
        const badges = [...document.querySelectorAll('[data-cart-count]')].map((el) => el.textContent.trim());
        return { count: cart.item_count, items: (cart.items || []).map((item) => ({ id: item.id, qty: item.quantity, title: item.product_title })), badges };
      } catch (e) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    throw new Error('cart.js not JSON: ' + last);
  });
}

async function clearCart(page) {
  await page.evaluate(async () => {
    await fetch('/cart/clear.js', { method: 'POST', credentials: 'same-origin' });
  });
}

async function waitForFlyer(page, timeout = 2500, shot) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const n = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer').length);
    if (n > 0) {
      if (shot) await page.screenshot({ path: shot });
      return n;
    }
    await sleep(40);
  }
  return 0;
}

async function waitNoFlyer(page, timeout = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const n = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer, [data-mm-fly-layer]').length);
    if (n === 0) return true;
    await sleep(50);
  }
  return false;
}

async function firstAtc(page) {
  return page.evaluate(() => {
    const btn = [...document.querySelectorAll('[data-mm-add-to-cart]')].find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 8 && r.height > 8 && !el.disabled;
    });
    if (!btn) return null;
    btn.scrollIntoView({ block: 'center' });
    const card = btn.closest('[data-mm-product-card], .mm-product-card, .product-item');
    const img = card && (card.querySelector('img.mm-card-media__layer.is-active') || card.querySelector('img'));
    return {
      title: btn.getAttribute('data-product-title') || '',
      src: img ? (img.currentSrc || img.src) : '',
    };
  });
}

async function clickFirstAtc(page) {
  await firstAtc(page);
  await sleep(150);
  return page.evaluate(() => {
    const btn = [...document.querySelectorAll('[data-mm-add-to-cart]')].find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 8 && r.height > 8 && !el.disabled;
    });
    if (!btn) return false;
    btn.click();
    return true;
  });
}

async function overflowOk(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

async function run() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const browser = await launch();
  let adds = 0;
  try {
    // A01 homepage
    {
      const { page, errors } = await open(browser, { width: 1440 });
      await clearCart(page);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 55000 });
      await injectFly(page);
      await sleep(400);
      let addCount = 0;
      page.on('request', (req) => {
        if (req.url().includes('/cart/add')) addCount += 1;
      });
      const meta = await firstAtc(page);
      await page.screenshot({ path: path.join(EVIDENCE, 'a01-before.png') });
      const clicked = await clickFirstAtc(page);
      const flyers = await waitForFlyer(page, 2500, path.join(EVIDENCE, 'a01-flight.png'));
      await sleep(650);
      const cleaned = await waitNoFlyer(page);
      await page.screenshot({ path: path.join(EVIDENCE, 'a01-after.png') });
      const cart = await cartState(page);
      const badgeMatch = cart.badges.every((b) => b === String(cart.count) || (cart.count >= 100 && b.includes('99')));
      record('A01', clicked && addCount === 1 && flyers === 1 && cart.count >= 1 ? 'PASS' : 'FAIL',
        `clicked=${clicked} adds=${addCount} flyers=${flyers} count=${cart.count} cleaned=${cleaned} meta=${meta && meta.title}`);
      const fl = (await flightsOf(page))[0] || {};
      record('A05', meta && meta.src && fl.src === meta.src.split('?')[0] ? 'PASS' : 'FAIL', `flyer=${fl.src} card=${meta && meta.src}`);
      record('A07', badgeMatch && cart.count >= 1 ? 'PASS' : 'FAIL', JSON.stringify(cart.badges) + ' vs ' + cart.count);
      record('A17', fl.target === 'header' && fl.miss !== null && fl.miss <= 25 ? 'PASS' : 'FAIL', JSON.stringify(fl));
      const baseline = await browser.newPage();
      const baseErrors = [];
      baseline.on('pageerror', (e) => baseErrors.push(String(e.message || e)));
      await baseline.goto(STORE + '/', { waitUntil: 'domcontentloaded', timeout: 55000 });
      await sleep(600);
      await baseline.close();
      const extraErrors = errors.filter((e) => !baseErrors.includes(e));
      record('A22', extraErrors.length === 0 ? 'PASS' : 'FAIL',
        `baseline=${baseErrors.length} extra=${extraErrors.join(' | ') || 'none'} observed=${errors.join(' | ')}`);
      record('A23', (await overflowOk(page)) ? 'PASS' : 'FAIL', '1440 overflow');
      await clearCart(page);
      await page.close();
      adds += addCount;
    }

    // A02 collection
    {
      const { page } = await open(browser, { pathname: '/collections/all', width: 1440 });
      await clearCart(page);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 55000 });
      await injectFly(page);
      const clicked = await clickFirstAtc(page);
      const flyers = await waitForFlyer(page);
      const cart = await cartState(page);
      record('A02', clicked && flyers >= 1 && cart.count >= 1 ? 'PASS' : 'FAIL',
        `clicked=${clicked} flyers=${flyers} count=${cart.count}`);
      await clearCart(page);
      await page.close();
    }

    // A03 PDP
    {
      const { page } = await open(browser, { width: 1440 });
      const href = await page.evaluate(() => {
        const a = document.querySelector('.mm-product-card a[href*="/products/"], a[href*="/products/"]');
        return a ? a.getAttribute('href') : '';
      });
      await page.close();
      if (!href) {
        record('A03', 'BLOCKED', 'no product link');
        record('A04', 'BLOCKED', 'no product link');
        record('A08', 'BLOCKED', 'no product link');
      } else {
        const pdpPath = href.startsWith('http') ? new URL(href).pathname : href;
        const opened = await open(browser, { pathname: pdpPath, width: 1440 });
        const page = opened.page;
        await clearCart(page);
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 55000 });
        await injectFly(page);
        const pdpImg = await page.evaluate(() => {
          const img = document.querySelector('.mm-product-gallery img, .productView-image img');
          return img ? (img.currentSrc || img.src) : '';
        });
        await page.evaluate(() => {
          const btn = document.getElementById('product-add-to-cart');
          if (btn) btn.click();
        });
        const flyers = await waitForFlyer(page, 4000);
        await sleep(800);
        const cart = await cartState(page);
        record('A03', flyers >= 1 && cart.count >= 1 ? 'PASS' : 'FAIL', `flyers=${flyers} count=${cart.count} img=${!!pdpImg}`);
        await clearCart(page);

        // A08 qty 3 (reload closes the drawer opened by A03)
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 55000 });
        await settle(page);
        await injectFly(page);
        await page.evaluate(() => {
          const qty = document.querySelector('form[action*="/cart/add"] [name="quantity"], .productView-quantity [name="quantity"]');
          if (qty) {
            qty.value = '3';
            qty.dispatchEvent(new Event('change', { bubbles: true }));
          }
          const btn = document.getElementById('product-add-to-cart');
          if (btn) btn.click();
        });
        const flyers3 = await waitForFlyer(page, 4000);
        await sleep(900);
        const cart3 = await cartState(page);
        const flights3 = (await flightsOf(page)).length;
        const lineQty = cart3.items[0] ? cart3.items[0].qty : 0;
        record('A08', flights3 === 1 && lineQty === 3 ? 'PASS' : 'FAIL', `flights=${flights3} polled=${flyers3} lineQty=${lineQty} count=${cart3.count}`);
        await clearCart(page);
        await page.close();

        // A04 sticky mobile
        const sticky = await open(browser, { pathname: pdpPath, width: 390, height: 844 });
        await clearCart(sticky.page);
        await sticky.page.reload({ waitUntil: 'domcontentloaded', timeout: 55000 });
        await injectFly(sticky.page);
        await sticky.page.evaluate(() => window.scrollTo(0, 900));
        await sleep(700);
        const target = await sticky.page.evaluate(() => {
          const t = window.mmFlyToCart && window.mmFlyToCart.findTarget && window.mmFlyToCart.findTarget();
          return t ? (t.classList.contains('mm-toolbar-cart') ? 'toolbar' : t.className) : '';
        });
        await sticky.page.evaluate(() => {
          const btn = document.querySelector('[data-mm-sticky-atc]') || document.getElementById('product-add-to-cart');
          if (btn) btn.click();
        });
        const flyersS = await waitForFlyer(sticky.page, 4000, path.join(EVIDENCE, 'a16-mobile.png'));
        await sleep(180);
        await sticky.page.screenshot({ path: path.join(EVIDENCE, 'a16-mobile-mid.png') });
        const flyerTarget = await sticky.page.evaluate(() => {
          const f = document.querySelector('.mm-fly-to-cart-flyer');
          return f ? f.dataset.mmFlyTarget : '';
        });
        await sleep(800);
        const cartS = await cartState(sticky.page);
        const flightsS = (await flightsOf(sticky.page)).length;
        record('A04', flightsS === 1 && cartS.count >= 1 ? 'PASS' : 'FAIL', `flights=${flightsS} polled=${flyersS} count=${cartS.count}`);
const fs16 = (await flightsOf(sticky.page))[0] || {};
        record('A16', fs16.target === 'toolbar' && fs16.miss !== null && fs16.miss <= 25 ? 'PASS' : 'FAIL', JSON.stringify(fs16));
        await clearCart(sticky.page);
        await sticky.page.close();
      }
    }

    // A06 success-only: delay add.js
    {
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      const { page } = await open(browser, {
        width: 1440,
        extra: (req) => {
          if (req.url().includes('/cart/add')) {
            held.then(() => req.continue().catch(() => {}));
            return false;
          }
          return true;
        },
      });
      await clearCart(page);
      await clickFirstAtc(page);
      await sleep(350);
      const early = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer').length);
      release();
      const flyers = await waitForFlyer(page, 4000);
      record('A06', early === 0 && flyers >= 1 ? 'PASS' : 'FAIL', `early=${early} after=${flyers}`);
      await sleep(700);
      await clearCart(page);
      await page.close();
    }

    // A09 inventory guard: huge qty via fetch, then UI if possible
    {
      const { page } = await open(browser, { width: 1440 });
      await clearCart(page);
      const blocked = await page.evaluate(async () => {
        const form = document.querySelector('[data-mm-product-form]');
        if (!form) return { ok: false, reason: 'no form' };
        const id = form.querySelector('[name="id"]').value;
        if (window.mmInventory && window.mmInventory.guardAdd) {
          const gate = await window.mmInventory.guardAdd(id, 9999, { form });
          return { ok: gate && gate.ok === false, gate };
        }
        return { ok: false, reason: 'no guard' };
      });
      await page.evaluate(() => {
        const form = document.querySelector('[data-mm-product-form]');
        const qty = form && form.querySelector('[name="quantity"]');
        if (qty) qty.value = '9999';
      });
      await clickFirstAtc(page);
      await sleep(800);
      const flyers = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer').length);
      const cart = await cartState(page);
      record('A09', flyers === 0 && cart.count === 0 ? 'PASS' : 'FAIL', `flyers=${flyers} count=${cart.count} guard=${blocked.ok}`);
      await page.close();
    }

    // A10 422
    {
      const { page } = await open(browser, {
        width: 1440,
        extra: (req) => {
          if (req.url().includes('/cart/add')) {
            req.respond({
              status: 422,
              contentType: 'application/json',
              body: JSON.stringify({ status: 422, message: 'Cart Error', description: 'test' }),
            }).catch(() => {});
            return false;
          }
          return true;
        },
      });
      await clickFirstAtc(page);
      await sleep(700);
      const flyers = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer').length);
      record('A10', flyers === 0 ? 'PASS' : 'FAIL', `flyers=${flyers}`);
      await page.close();
    }

    // A11 network error
    {
      const { page } = await open(browser, {
        width: 1440,
        extra: (req) => {
          if (req.url().includes('/cart/add')) {
            req.abort('failed').catch(() => {});
            return false;
          }
          return true;
        },
      });
      await clickFirstAtc(page);
      await sleep(700);
      const flyers = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer').length);
      record('A11', flyers === 0 ? 'PASS' : 'FAIL', `flyers=${flyers}`);
      await page.close();
    }

    // A12 two rapid adds
    {
      const { page } = await open(browser, { width: 1440 });
      await clearCart(page);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 55000 });
      await injectFly(page);
      const clickedTwo = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('[data-mm-add-to-cart]')].filter((el) => !el.disabled);
        if (btns.length < 2) return 0;
        btns[0].click();
        btns[1].click();
        return 2;
      });
      await page.waitForFunction(() => window.__flights.length >= 2, { timeout: 10000 }).catch(() => {});
      const leftover = (await waitNoFlyer(page)) ? 0 : 1;
      const flights12 = (await flightsOf(page)).length;
      const cart = await cartState(page);
      record('A12', clickedTwo === 2 && flights12 === 2 && leftover === 0 && cart.items.length >= 2 && cart.count >= 2 ? 'PASS' : 'FAIL',
        `clicked=${clickedTwo} flights=${flights12} count=${cart.count} leftover=${leftover} items=${cart.items.length}`);
      await clearCart(page);
      await page.close();
    }

    // A13 reordered responses
    {
      const pending = [];
      const { page } = await open(browser, {
        width: 1440,
        extra: (req) => {
          if (req.url().includes('/cart/add')) {
            pending.push(req);
            if (pending.length === 2) {
              pending[1].continue().catch(() => {});
              setTimeout(() => pending[0].continue().catch(() => {}), 250);
            }
            return false;
          }
          return true;
        },
      });
      await clearCart(page);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 55000 });
      await injectFly(page);
      const srcs = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-mm-product-card]')];
        return cards.slice(0, 2).map((card) => {
          const img = card.querySelector('img');
          const btn = card.querySelector('[data-mm-add-to-cart]');
          if (btn) btn.click();
          return img ? (img.currentSrc || img.src).split('?')[0] : '';
        });
      });
      await sleep(3500);
      const cart = await cartState(page);
      const order = (await flightsOf(page)).map((f) => f.src);
      record('A13', cart.items.length === 2 && order.length === 2 && order[0] === srcs[1] && order[1] === srcs[0] ? 'PASS' : 'FAIL',
        `items=${cart.items.length} flights=${JSON.stringify(order)} cards=${JSON.stringify(srcs)}`);
      await clearCart(page);
      await page.close();
    }

    // A14 missing image
    {
      const { page } = await open(browser, { width: 1440 });
      await clearCart(page);
      await page.evaluate(() => {
        document.querySelectorAll('.mm-product-card img, [data-mm-product-card] img').forEach((img) => {
          img.removeAttribute('src');
          img.removeAttribute('srcset');
          img.src = '';
        });
      });
      await clickFirstAtc(page);
      await sleep(1800);
      const cart = await cartState(page);
      record('A14', cart.count >= 1 ? 'PASS' : 'FAIL', `count=${cart.count}`);
      await clearCart(page);
      await page.close();
    }

    // A15 no visible cart target
    {
      const { page } = await open(browser, { width: 1440 });
      await clearCart(page);
      await page.evaluate(() => {
        document.querySelectorAll('.header__icon--cart, .mm-toolbar-cart, .cart-icon-bubble, #cart-icon-bubble').forEach((el) => {
          el.style.display = 'none';
          el.style.visibility = 'hidden';
        });
      });
      await clickFirstAtc(page);
      await sleep(400);
      const flyers = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer').length);
      await sleep(1400);
      const cart = await cartState(page);
      record('A15', flyers === 0 && cart.count >= 1 ? 'PASS' : 'FAIL', `flyers=${flyers} count=${cart.count}`);
      await clearCart(page);
      await page.close();
    }

    // A18 drawer
    {
      const { page } = await open(browser, { width: 1440 });
      await page.evaluate(() => {
        const cart = document.querySelector('.header__icon--cart');
        if (cart) cart.click();
      });
      await sleep(600);
      const openDrawer = await page.evaluate(() => document.body.classList.contains('cart-sidebar-show'));
      await page.evaluate(() => {
        const close = document.querySelector('#halo-cart-sidebar .halo-sidebar-close, [data-close-cart-sidebar]');
        if (close) close.click();
        else document.body.classList.remove('cart-sidebar-show');
      });
      await sleep(400);
      const closed = await page.evaluate(() => !document.body.classList.contains('cart-sidebar-show'));
      record('A18', openDrawer && closed ? 'PASS' : 'FAIL', `open=${openDrawer} closed=${closed}`);
      await page.close();
    }

    // A19 cleanup on resize/nav
    {
      const { page } = await open(browser, { width: 1440 });
      await clickFirstAtc(page);
      await waitForFlyer(page);
      await page.setViewport({ width: 1280, height: 900 });
      await sleep(200);
      const afterResize = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer, [data-mm-fly-layer]').length);
      await page.goto(STORE + '/collections/all', { waitUntil: 'domcontentloaded', timeout: 55000 });
      const afterNav = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer, [data-mm-fly-layer]').length);
      record('A19', afterResize === 0 && afterNav === 0 ? 'PASS' : 'FAIL', `resize=${afterResize} nav=${afterNav}`);
      await clearCart(page);
      await page.close();
    }

    // A19 scroll
    {
      const { page } = await open(browser, { width: 1440 });
      await clickFirstAtc(page);
      const seen = await page.waitForFunction(() => {
        if (!document.querySelector('.mm-fly-to-cart-flyer')) return false;
        window.scrollBy({ top: 600, behavior: 'instant' });
        return true;
      }, { timeout: 8000, polling: 'raf' }).then(() => true, () => false);
      await sleep(100);
      const left = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer, [data-mm-fly-layer]').length);
      record('A19-SCROLL', seen && left === 0 ? 'PASS' : 'FAIL', `flight=${seen} left=${left}`);
      await clearCart(page);
      await page.close();
    }

    // A20 reduced motion
    {
      const { page } = await open(browser, { width: 1440, reduced: true });
      await clearCart(page);
      await clickFirstAtc(page);
      await sleep(500);
      const flyers = await page.evaluate(() => document.querySelectorAll('.mm-fly-to-cart-flyer').length);
      await sleep(1200);
      const cart = await cartState(page);
      record('A20', flyers === 0 && cart.count >= 1 ? 'PASS' : 'FAIL', `flyers=${flyers} count=${cart.count}`);
      await clearCart(page);
      await page.close();
    }

    // A21 keyboard
    {
      const { page } = await open(browser, { width: 1440 });
      const focused = await page.evaluate(() => {
        const btn = document.querySelector('[data-mm-add-to-cart]');
        if (!btn) return false;
        btn.focus();
        return document.activeElement === btn;
      });
      record('A21', focused ? 'PASS' : 'FAIL', `focused=${focused}`);
      await page.close();
    }

    // search ATC coverage
    {
      const { page } = await open(browser, { pathname: '/search?q=a', width: 1440 });
      const has = await page.evaluate(() => !!document.querySelector('[data-mm-add-to-cart]'));
      if (!has) record('SEARCH', 'BLOCKED', 'no ATC on search');
      else {
        await clearCart(page);
        await clickFirstAtc(page);
        const flyers = await waitForFlyer(page);
        const cart = await cartState(page);
        record('SEARCH', flyers >= 1 && cart.count >= 1 ? 'PASS' : 'FAIL', `flyers=${flyers} count=${cart.count}`);
        await clearCart(page);
      }
      await page.close();
    }

    // responsive overflow
    const widths = [320, 360, 390, 430, 670, 768, 820, 1024, 1440, 1920];
    let respFail = [];
    {
      const { page } = await open(browser, { width: 1440, height: 900 });
      for (const width of widths) {
        await page.setViewport({ width, height: 900, isMobile: width <= 430, hasTouch: width <= 430 });
        await sleep(250);
        const ok = await overflowOk(page);
        if (!ok) respFail.push(width);
      }
      await page.close();
    }
    record('RESPONSIVE', respFail.length ? 'FAIL' : 'PASS', respFail.length ? respFail.join(',') : widths.join('/'));
  } finally {
    await browser.close();
  }

  const summary = {
    results,
    pass: results.filter((r) => r.status === 'PASS').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
    blocked: results.filter((r) => r.status === 'BLOCKED').length,
  };
  fs.writeFileSync(path.join(EVIDENCE, 'results.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  if (summary.fail) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
