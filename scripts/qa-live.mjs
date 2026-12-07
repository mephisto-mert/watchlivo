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
    for (const [w, h] of [[1440, 900], [1024, 800], [375, 812]]) {
      const page = await browser.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.setViewport({ width: w, height: h });
      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await page.waitForSelector('.floating-dock .dock-btn', { timeout: 10000 });

      const stats = await page.evaluate(() => {
        const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const btns = [...document.querySelectorAll('.floating-dock .dock-btn')].map((b) => b.getBoundingClientRect());
        const tops = btns.map((r) => Math.round(r.top));
        const hero = document.querySelector('img.wl-cinema-hero-bg');
        return {
          overflowX,
          dockCount: btns.length,
          rowSpreadPx: tops.length ? Math.max(...tops) - Math.min(...tops) : 0,
          heroFetchPriority: hero ? (hero.fetchPriority || hero.getAttribute('fetchpriority') || '') : '',
        };
      });

      assert(pageErrors.length === 0, `${w}x${h} pageErrors: ${pageErrors.join('; ')}`);
      assert(stats.overflowX === 0, `${w}x${h} horizontal overflow: ${stats.overflowX}px`);
      if (w === 375) {
        assert(stats.dockCount === 6, `Mobile dock expected 6 buttons, got ${stats.dockCount}`);
        assert(stats.rowSpreadPx <= 2, `Mobile dock wrapped onto multiple rows (spread=${stats.rowSpreadPx}px)`);
      }
      if (w === 1440) {
        assert(stats.heroFetchPriority === 'high', `Hero image missing fetchpriority="high" (got "${stats.heroFetchPriority}")`);
      }
      await page.close();
    }

    // Desktop Theme Studio & Sinema+ search flex verification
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
    await page.close();
  } finally {
    await browser.close();
  }
  console.log('   OK: 1440/1024/375 viewports, 6-tab dock, hero LCP, 4 themes, and Sinema+ flex verified.');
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
