// Screenshot + smoke-test driver for the Long Tail Survival Edition (dev tooling, NOT part of the entry).
// Rebuilds out/ with main.ts from the sample study, serves it, opens the dashboard in Chromium
// at 1280x800, records console errors and failed/external requests, and writes real JPEG renders
// into screenshots/. Run from the repository root: node tools/shots.mjs
import { createRequire } from 'node:module';
import { readFileSync, existsSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';

// Playwright resolves from this repo's own node_modules when installed; otherwise it
// falls back to a shared install (set PLAYWRIGHT_NODE_MODULES to that folder).
const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  const fallback = process.env.PLAYWRIGHT_NODE_MODULES ?? '/home/hatch/workspace/makefun/node_modules';
  ({ chromium } = createRequire(join(fallback, 'playwright', 'package.json'))('playwright'));
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out');
const PORT = 8903;

const inputIdx = process.argv.indexOf('--input');
const INPUT = inputIdx >= 0 && process.argv[inputIdx + 1] ? process.argv[inputIdx + 1] : 'data/sample.json';

rmSync(OUT, { recursive: true, force: true });
const build = spawnSync('node', ['main.ts', '--input', INPUT, '--output', 'out'], {
  cwd: ROOT,
  encoding: 'utf8',
});
if (build.status !== 0) {
  process.stderr.write(build.stdout + build.stderr);
  process.exit(1);
}
process.stdout.write(build.stdout);

const board = JSON.parse(readFileSync(join(OUT, 'board.json'), 'utf8'));
const firstSurvivor = board.survivors[0]?.pool_address ?? '';

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0].split('#')[0]);
  const file = join(OUT, path === '/' ? 'dashboard/index.html' : path);
  if (!file.startsWith(OUT) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(PORT, resolve));

const shots = [
  { name: '1-launchpads.jpg', url: '/dashboard/index.html', wait: 1200 },
  { name: '2-survivors.jpg', url: '/dashboard/index.html#tab=survivors', wait: 1200 },
  { name: '3-detail.jpg', url: `/dashboard/index.html#tab=survivors&p=${firstSurvivor}`, wait: 1500 },
  { name: '4-curve.jpg', url: '/dashboard/index.html', wait: 1200, scroll: '.curve-panel' },
  { name: '5-method.jpg', url: '/dashboard/index.html#tab=method', wait: 1200 },
];

mkdirSync(join(ROOT, 'screenshots'), { recursive: true });

const browser = await chromium.launch();
let failures = 0;
for (const shot of shots) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  const badRequests = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith(`http://localhost:${PORT}`) && !url.startsWith('data:')) badRequests.push(url);
  });
  page.on('requestfailed', (req) => badRequests.push(`FAILED ${req.url()}`));
  await page.goto(`http://localhost:${PORT}${shot.url}`, { waitUntil: 'load' });
  await page.waitForTimeout(shot.wait);
  if (shot.scroll) await page.evaluate((sel) => document.querySelector(sel)?.scrollIntoView(), shot.scroll);
  const out = join(ROOT, 'screenshots', shot.name);
  await page.screenshot({ path: out, type: 'jpeg', quality: 88 });
  const size = statSync(out).size;
  const state = await page.evaluate(() => {
    const d = window.SURVIVAL;
    if (!d) return null;
    return {
      source: d.source,
      launchpads: d.launchpads.length,
      survivors: d.survivors.length,
      launchpadRows: document.querySelectorAll('tbody tr').length,
      dialog: !!document.querySelector('dialog[open]'),
      banner: (document.querySelector('.banner')?.textContent ?? '').slice(0, 40),
    };
  });
  console.log(`${shot.name}: ${Math.round(size / 1024)}KB state=${JSON.stringify(state)} consoleErrors=${errors.length} badRequests=${badRequests.length}`);
  if (errors.length) console.log('  ERRORS:', errors.slice(0, 5));
  if (badRequests.length) console.log('  BAD REQ:', badRequests.slice(0, 5));
  if (size > 512 * 1024) { console.log('  OVER 512KiB cap!'); failures += 1; }
  if (errors.length || badRequests.length) failures += 1;
  if (state === null || state.launchpads === 0) { console.log('  NO DATA RENDERED'); failures += 1; }
  await page.close();
}
await browser.close();
server.close();
console.log(failures === 0 ? 'ALL SHOTS OK' : `${failures} SHOT(S) WITH PROBLEMS`);
process.exit(failures === 0 ? 0 : 1);
