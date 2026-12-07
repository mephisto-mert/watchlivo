#!/usr/bin/env node
// Synchronize and verify local static ?v=... cache-busting tokens and sw.js STATIC_CACHE across Watchlivo.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const STATIC_DIR = path.join(ROOT, 'static');
const JS_DIR = path.join(STATIC_DIR, 'js');

const ASSET_VER_RE = /(\/(?:static\/)?[^\s'"`)]+?\.(?:js|css|svg|png)\?v=)(2026\d{4}_v\d+)|((?:\.\.?\/)[^\s'"`)]+?\.(?:js|css|svg|png)\?v=)(2026\d{4}_v\d+)/g;
const SW_HEADER_RE = /(\/\/\s*Watchlivo Service Worker v)(2026\d{4}_v\d+)/;
const SW_CACHE_RE = /(const STATIC_CACHE\s*=\s*['"]watchlivo-static-)(2026\d{4}_v\d+)(['"])/;

function collectTargets() {
  const files = [
    path.join(STATIC_DIR, 'index.html'),
    path.join(STATIC_DIR, 'desktop-auth.html'),
    path.join(STATIC_DIR, 'sw.js'),
  ];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (/backup/i.test(entry.name)) continue;
        walk(full);
      } else if (entry.name.endsWith('.js')) {
        files.push(full);
      }
    }
  };
  if (fs.existsSync(JS_DIR)) walk(JS_DIR);
  return files;
}

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const newVersion = args.find((a) => /^2026\d{4}_v\d+$/.test(a));

if (!checkOnly && !newVersion) {
  console.error('Usage: node scripts/bump-assets.mjs <2026MMDD_vNNN> | --check');
  process.exit(1);
}

const targets = collectTargets();

if (checkOnly) {
  const swPath = path.join(STATIC_DIR, 'sw.js');
  const swTxt = fs.readFileSync(swPath, 'utf8');
  const swMatch = swTxt.match(SW_CACHE_RE);
  if (!swMatch) {
    console.error('Missing STATIC_CACHE version in static/sw.js');
    process.exit(1);
  }
  const expected = swMatch[2];
  const mismatches = [];
  for (const file of targets) {
    const rel = path.relative(ROOT, file);
    const txt = fs.readFileSync(file, 'utf8');
    if (file === swPath) {
      const hm = txt.match(SW_HEADER_RE);
      if (!hm || hm[2] !== expected) mismatches.push(`${rel}: header=${hm?.[2] || 'missing'} expected=${expected}`);
      continue;
    }
    for (const m of txt.matchAll(ASSET_VER_RE)) {
      const prefix = m[1] || m[3] || '';
      if (/^https?:/i.test(prefix)) continue;
      const ver = m[2] || m[4];
      if (ver !== expected) mismatches.push(`${rel}: ${prefix}${ver} != ${expected}`);
    }
  }
  if (mismatches.length) {
    console.error(`Asset version mismatches (${mismatches.length}):\n` + mismatches.slice(0, 20).join('\n'));
    process.exit(1);
  }
  console.log(`Asset versions synchronized across ${targets.length} files (${expected})`);
  process.exit(0);
}

let updatedCount = 0;
for (const file of targets) {
  const orig = fs.readFileSync(file, 'utf8');
  let next = orig.replace(ASSET_VER_RE, (full, p1, v1, p2, v2) => {
    const prefix = p1 || p2;
    return `${prefix}${newVersion}`;
  });
  if (file.endsWith(`${path.sep}sw.js`)) {
    next = next
      .replace(SW_HEADER_RE, `$1${newVersion}`)
      .replace(SW_CACHE_RE, `$1${newVersion}$3`);
  }
  if (next !== orig) {
    fs.writeFileSync(file, next, 'utf8');
    updatedCount += 1;
  }
}

console.log(`Updated asset version to ${newVersion} in ${updatedCount} of ${targets.length} files.`);
