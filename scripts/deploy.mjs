#!/usr/bin/env node
// One-command Watchlivo verification, static asset dual-sync, Cloudflare deploy & live /api/health verification.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const run = (cmd) => {
  console.log(`\n▶ ${cmd}`);
  execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
};

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirSync(s, d);
    else fs.copyFileSync(s, d);
  }
}

console.log('1/4 Running syntax & unit test suite...');
for (const f of [
  'workers/ha-gateway/worker.js',
  'workers/ha-gateway/edge_autonomous.js',
  'workers/ha-gateway/edge_streams.js',
  'workers/ha-gateway/edge_extractors.js',
  'workers/ha-gateway/edge_rooms.js',
]) {
  run(`node --check ${f}`);
}
run('node scripts/bump-assets.mjs --check');
run('node --test tests/test_auth_do.mjs tests/test_abr.mjs tests/test_room_features.mjs');

console.log('\n2/4 Syncing static/ -> workers/ha-gateway/public/ & public/static/...');
copyDirSync(path.join(ROOT, 'static'), path.join(ROOT, 'workers', 'ha-gateway', 'public'));
copyDirSync(path.join(ROOT, 'static'), path.join(ROOT, 'workers', 'ha-gateway', 'public', 'static'));

console.log('\n3/4 Deploying watchlivo-ha-gateway to Cloudflare Edge...');
run('npx wrangler deploy -c workers/ha-gateway/wrangler.toml');

console.log('\n4/4 Verifying live https://watchlivo.online/api/health...');
const resp = await fetch('https://watchlivo.online/api/health', {
  headers: { 'User-Agent': 'Mozilla/5.0 WatchlivoDeployCheck' },
});
if (!resp.ok) {
  console.error(`❌ Live health check failed: HTTP ${resp.status}`);
  process.exit(1);
}
const health = await resp.json();
console.log('✅ Live Health OK:', JSON.stringify(health));

if (process.argv.includes('--qa')) {
  console.log('\n5/5 Running automated live QA gate after edge propagation...');
  await new Promise((r) => setTimeout(r, 5000));
  run('node scripts/qa-live.mjs');
}
