#!/usr/bin/env node
// Automated Watchlivo Live Production QA Gate (HTTP + Telemetry + Multi-Viewport Puppeteer + Hallmark sloplint --render).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE_URL = process.env.WATCHLIVO_QA_URL || 'https://watchlivo.online';
const ROOT = process.cwd();
const HOME_DIR = process.env.USERPROFILE || process.env.HOME || os.homedir();
const SLOPLINT = path.join(HOME_DIR, '.agents', 'skills', 'hallmark', 'scripts', 'sloplint.mjs');
const HALLMARK_CSS = path.join(ROOT, 'static', 'css', 'hallmark-tokens.css');

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || '';
}

async function loadPuppeteer() {
  let root = '';
  try {
    root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  } catch {}
  const candidates = [
    root ? path.join(root, 'puppeteer-core', 'lib', 'puppeteer', 'puppeteer-core.js') : '',
    'C:\\Users\\pc\\AppData\\Roaming\\npm\\node_modules\\puppeteer-core\\lib\\puppeteer\\puppeteer-core.js',
  ].filter((p) => p && fs.existsSync(p));
  if (!candidates.length) throw new Error('puppeteer-core global package not found');
  const mod = await import(pathToFileURL(candidates[0]).href);
  return mod.default;
}

function assert(cond, msg) {
  if (!cond) throw new Error(`QA Assertion Failed: ${msg}`);
}

async function verifyHttpAndTelemetry() {
  console.log('1/3 Verifying live HTTP endpoints & first-party /api/telemetry...');
  for (const p of ['/', '/api/health', '/desktop-auth.html', '/sw.js']) {
    const r = await fetch(`${BASE_URL}${p}`);
    assert(r.status === 200, `${p} returned HTTP ${r.status}`);
  }
  const telPost = await fetch(`${BASE_URL}/api/telemetry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'web_vitals', lcp: 850, cls: 0.01 }),
  });
  assert(telPost.status === 200, `/api/telemetry POST returned ${telPost.status}`);
  const telData = await telPost.json();
  assert(telData.ok === true && telData.recorded === true, 'Telemetry POST response invalid');

  const telSum = await fetch(`${BASE_URL}/api/telemetry/summary`);
  assert(telSum.status === 200, `/api/telemetry/summary GET returned ${telSum.status}`);
  const sumData = await telSum.json();
  assert(sumData.ok === true && typeof sumData.counts?.web_vitals === 'number', 'Telemetry summary invalid');
  console.log('   OK: HTTP 200 across all endpoints + /api/telemetry healthy.');
}

async function verifyBrowserFlows() {
  console.log('2/3 Verifying multi-viewport DOM, 6-tab dock, LCP hero, and Theme Studio...');
  const chrome = findChrome();
  assert(chrome, 'Chrome executable not found');
  const puppeteer = await loadPuppeteer();
  const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--no-sandbox'] });

  try {
    const viewports = [
      { w: 1440, h: 900, mobile: false },
      { w: 1024, h: 800, mobile: false },
      { w: 393, h: 852, mobile: true },
      { w: 375, h: 812, mobile: true },
      { w: 320, h: 568, mobile: true },
      { w: 667, h: 375, mobile: true, landscape: true },
    ];
    for (const vp of viewports) {
      const page = await browser.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.setViewport({ width: vp.w, height: vp.h, isMobile: vp.mobile, hasTouch: vp.mobile });
      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await page.waitForSelector('.floating-dock .dock-btn', { timeout: 10000 });

      const stats = await page.evaluate(() => {
        const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const dock = document.querySelector('.floating-dock');
        const dockRect = dock ? dock.getBoundingClientRect() : null;
        const btns = [...document.querySelectorAll('.floating-dock .dock-btn')].map((b) => b.getBoundingClientRect());
        const tops = btns.map((r) => Math.round(r.top));
        const maxBtnBottom = btns.length ? Math.max(...btns.map((r) => r.bottom)) : 0;
        const logo = document.querySelector('.top-nav-capsule .logo');
        const logoRect = logo ? logo.getBoundingClientRect() : null;
        const tvCard = document.querySelector('.tv-channels-grid .tv-glass-card');
        const hero = document.querySelector('img.wl-cinema-hero-bg');
        return {
          overflowX,
          dockCount: btns.length,
          rowSpreadPx: tops.length ? Math.max(...tops) - Math.min(...tops) : 0,
          dockBottom: dockRect ? dockRect.bottom : 0,
          maxBtnBottom,
          logoWidth: logoRect ? logoRect.width : 0,
          logoScrollW: logo ? logo.scrollWidth : 0,
          logoClientW: logo ? logo.clientWidth : 0,
          tvCardWidth: tvCard ? tvCard.getBoundingClientRect().width : 0,
          heroFetchPriority: hero ? (hero.fetchPriority || hero.getAttribute('fetchpriority') || '') : '',
        };
      });

      assert(pageErrors.length === 0, `${vp.w}x${vp.h} pageErrors: ${pageErrors.join('; ')}`);
      assert(stats.overflowX === 0, `${vp.w}x${vp.h} horizontal overflow: ${stats.overflowX}px`);
      if (vp.mobile) {
        assert(stats.dockCount === 6, `${vp.w}x${vp.h} dock expected 6 buttons, got ${stats.dockCount}`);
        assert(stats.rowSpreadPx <= 2, `${vp.w}x${vp.h} dock wrapped onto multiple rows (spread=${stats.rowSpreadPx}px)`);
        assert(stats.logoWidth >= 32, `${vp.w}x${vp.h} logo too small (${stats.logoWidth}px)`);
        assert(stats.logoScrollW <= stats.logoClientW + 2, `${vp.w}x${vp.h} logo clipped (scrollW=${stats.logoScrollW} > clientW=${stats.logoClientW})`);
      }
      if (vp.w === 393 && stats.tvCardWidth > 0) {
        assert(stats.tvCardWidth >= 300, `393x852 .tv-glass-card expected 1-column (>=300px), got ${stats.tvCardWidth}px`);
      }
      if (vp.landscape) {
        assert(stats.maxBtnBottom <= stats.dockBottom + 1, `667x375 dock btn bottom (${stats.maxBtnBottom}) clipped past dock (${stats.dockBottom})`);
      }
      if (vp.w === 1440) {
        assert(stats.heroFetchPriority === 'high', `Hero image missing fetchpriority="high" (got "${stats.heroFetchPriority}")`);
      }
      await page.close();
    }

    // Desktop Theme Studio, Sinema+ search flex & sparse shelf backfill verification
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector('#nav-account-btn', { timeout: 10000 });
    await page.click('#nav-account-btn');
    await page.waitForSelector('#wl-open-theme-settings-btn', { timeout: 10000 });
    await page.click('#wl-open-theme-settings-btn');
    await page.waitForSelector('.theme-card[data-theme-id]', { timeout: 10000 });

    const themeIds = await page.evaluate(() =>
      [...document.querySelectorAll('.theme-card[data-theme-id]')].map((el) => el.dataset.themeId)
    );
    assert(
      JSON.stringify(themeIds) === JSON.stringify(['crimson-salon', 'oled-cinema', 'amber-projector', 'arctic-studio']),
      `Unexpected Theme Studio IDs: ${JSON.stringify(themeIds)}`
    );

    await page.click('.theme-card[data-theme-id="oled-cinema"]');
    await new Promise((r) => setTimeout(r, 80));
    const appliedTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    assert(appliedTheme === 'oled-cinema', `Expected oled-cinema theme active, got ${appliedTheme}`);
    await page.click('.theme-card[data-theme-id="crimson-salon"]');
    await page.evaluate(() => {
      document.querySelectorAll('.popup-close-x').forEach((b) => b.click());
    });

    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.floating-dock .dock-btn')].find((b) => /Sinema\+/i.test(b.innerText));
      btn?.click();
    });
    await page.waitForSelector('.sel-search', { timeout: 10000 });
    const selDisplay = await page.evaluate(() => getComputedStyle(document.querySelector('.sel-search')).display);
    assert(selDisplay === 'flex', `Expected Sinema+ .sel-search display:flex, got ${selDisplay}`);

    // Wait up to 8s for sparse category shelf backfill (tr, anime, horror, doc >= 10 cards each)
    await page.waitForFunction(() => {
      return ['tr', 'anime', 'horror', 'doc'].every((id) => {
        return document.querySelectorAll(`section[data-shelf="${id}"] .cat-shelf-row .poster`).length >= 10;
      });
    }, { timeout: 10000 });
    const shelfCounts = await page.evaluate(() => {
      const out = {};
      for (const id of ['tr', 'anime', 'horror', 'doc', 'animation', 'dublaj']) {
        out[id] = document.querySelectorAll(`section[data-shelf="${id}"] .cat-shelf-row .poster`).length;
      }
      return out;
    });
    console.log('   OK: Backfilled Sinema+ shelf counts:', JSON.stringify(shelfCounts));
    await page.close();
  } finally {
    await browser.close();
  }
  console.log('   OK: 6 desktop/mobile viewports, 6-tab dock, TV 1-col, logo, hero LCP, 4 themes, Sinema+ flex, and shelves verified.');
}

function runSloplintRender() {
  if (!fs.existsSync(SLOPLINT)) {
    console.log('3/3 Skipping sloplint --render (global skill script not installed).');
    return;
  }
  console.log('3/3 Running Hallmark sloplint --render on / and /desktop-auth.html...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlivo-qa-'));
  try {
    const mainDir = path.join(tmpRoot, 'main');
    const authDir = path.join(tmpRoot, 'auth');
    fs.mkdirSync(mainDir, { recursive: true });
    fs.mkdirSync(authDir, { recursive: true });

    const runLint = (cwd, args) => {
      const raw = execSync(`node "${SLOPLINT}" ${args}`, { cwd, encoding: 'utf8' });
      return JSON.parse(raw);
    };

    const mainRes = runLint(mainDir, `"${HALLMARK_CSS}" --url "${BASE_URL}/" --scope app --render --json`);
    assert(mainRes.summary.fails === 0 && mainRes.summary.reflex === 0, `Main render QA failed: ${JSON.stringify(mainRes.summary)}`);

    const authRes = runLint(authDir, `--url "${BASE_URL}/desktop-auth.html" --scope app --render --json`);
    assert(authRes.summary.fails === 0 && authRes.summary.reflex === 0, `Desktop auth render QA failed: ${JSON.stringify(authRes.summary)}`);

    console.log(`   OK: Live sloplint --render / (${mainRes.summary.fails} FAIL, ${mainRes.summary.reflex} REFLEX, ${mainRes.summary.warns} WARN) & /desktop-auth.html (${authRes.summary.fails} FAIL, ${authRes.summary.reflex} REFLEX, ${authRes.summary.warns} WARN).`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

await verifyHttpAndTelemetry();
await verifyBrowserFlows();
runSloplintRender();
console.log('✅ All automated Watchlivo Live QA checks PASSED.');
