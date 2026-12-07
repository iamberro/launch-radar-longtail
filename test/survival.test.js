// Long Tail Survival Edition tests: the survival model, the peer-multiple adaptation,
// the sample generator's determinism, and the page's mirror of them.
// Run with: node --test test/survival.test.js  (from the repository root)
// Self-contained: no network, no kit paths, no live data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  aliveAtEnd,
  aliveOnDay,
  buildStudy,
  closeOnDay,
  dataScript,
  deathDay,
  drawdownFromPeak,
  launchPriceOf,
  launchpadStats,
  overallStats,
  parseStudyInput,
  peakMultiple,
  studyIssue,
  survivalCurve,
  toProtocol,
} from '../lib/survival.ts';
import { buildSample } from '../lib/sample.ts';
import { MODEL, impliedValue, peerPricing } from '../lib/model.ts';
import { closesFromOhlcv, megafilterUrl, ohlcvUrl } from '../tools/fetch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

/** A hand-built pool: closes are daily, index 0 is creation day. */
function pool(overrides) {
  return {
    pool_address: 'pool-a',
    token_address: 'token-a',
    token_name: 'Test Token',
    token_symbol: 'TEST',
    launchpad: 'pump-fun',
    cohort: '30d',
    pool_created_at: '2026-11-07T12:00:00Z',
    launch_price_usd: 1,
    fdv_usd: 10000,
    reserve_in_usd: 5000,
    closes: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    ...overrides,
  };
}

test('launch price and close resolution carry a missing candle forward', () => {
  const p = pool({ closes: [null, 2, null, null, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5] });
  assert.equal(launchPriceOf(p), 2, 'launch is the first non-null close');
  assert.equal(closeOnDay(p, 0), null, 'no close on or before creation day');
  assert.equal(closeOnDay(p, 2), 2, 'day 2 carries day 1 forward');
  assert.equal(closeOnDay(p, 4), 0.5);
  assert.equal(launchPriceOf(pool({ closes: Array(31).fill(null) })), null, 'all-null closes have no launch price');
});

test('alive, death day, peak and drawdown follow the 5% rule exactly', () => {
  const flat = pool({});
  assert.equal(aliveOnDay(flat, 30), true);
  assert.equal(deathDay(flat), null);
  assert.equal(aliveAtEnd(flat), true);
  assert.equal(peakMultiple(flat), 1);
  assert.equal(drawdownFromPeak(flat), 0);

  // Rugs on day 2: 0.5 on day 1, 0.04 on day 2.
  const rug = pool({ closes: [1, 0.5, 0.04, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02] });
  assert.equal(aliveOnDay(rug, 1), true);
  assert.equal(aliveOnDay(rug, 2), false);
  assert.equal(deathDay(rug), 2);
  assert.equal(aliveAtEnd(rug), false);

  // Slow bleed at 0.9x a day: 0.9^28 = 0.0526 alive, 0.9^29 = 0.0473 dead on day 29.
  const bleedCloses = [1];
  for (let d = 1; d <= 30; d++) bleedCloses.push(Number((Math.pow(0.9, d)).toPrecision(6)));
  const bleed = pool({ closes: bleedCloses });
  assert.equal(deathDay(bleed), 29);
  assert.equal(aliveOnDay(bleed, 28), true);
  assert.equal(aliveOnDay(bleed, 29), false);

  // Ran to 2x on day 1, then slid to 0.55: peak 2x, drawdown 72.5%.
  const ranCloses = [1, 2];
  for (let d = 2; d <= 30; d++) ranCloses.push(Number((2 - 0.05 * (d - 1)).toPrecision(6)));
  const ran = pool({ closes: ranCloses });
  assert.equal(peakMultiple(ran), 2);
  assert.equal(drawdownFromPeak(ran), 0.725);
  assert.equal(aliveAtEnd(ran), true);

  // Price holds but the reserve is gone: dead at the end.
  const dry = pool({ reserve_in_usd: 500 });
  assert.equal(aliveOnDay(dry, 30), true, 'price alone says alive');
  assert.equal(aliveAtEnd(dry), false, 'no liquidity left means dead');
});

test('cohort stats and the survival curve are exact on a hand-built set', () => {
  const flat = pool({ pool_address: 'pool-flat' });
  const rugCloses = [1, 0.5, 0.04];
  while (rugCloses.length < 31) rugCloses.push(0.02);
  const rug = pool({ pool_address: 'pool-rug', closes: rugCloses });
  const bleedCloses = [1];
  for (let d = 1; d <= 30; d++) bleedCloses.push(Number((Math.pow(0.9, d)).toPrecision(6)));
  const bleed = pool({ pool_address: 'pool-bleed', closes: bleedCloses });
  const ranCloses = [1, 2];
  for (let d = 2; d <= 30; d++) ranCloses.push(Number((2 - 0.05 * (d - 1)).toPrecision(6)));
  const ran = pool({ pool_address: 'pool-ran', closes: ranCloses });
  const young = pool({ pool_address: 'pool-young', cohort: '7d', closes: [1, 1, 1, 1, 1, 1, 1, 1] });
  const pools = [flat, rug, bleed, ran, young];

  const stats = launchpadStats('pump-fun', pools);
  assert.equal(stats.n30, 4);
  assert.equal(stats.n7, 1);
  assert.equal(stats.alive7_pct, 100, 'the 7d pool is alive');
  assert.equal(stats.alive7_30_pct, 75, '3 of 4 alive on day 7');
  assert.equal(stats.alive30_pct, 50, 'flat + ran alive at day 30');
  assert.equal(stats.above_launch_7d_pct, 50, 'flat + ran at or above launch on day 7');
  assert.equal(stats.above_launch_30d_pct, 25, 'only flat at or above launch on day 30');
  assert.equal(stats.rug_rate_30d_pct, 50, 'rug + bleed died');
  assert.equal(stats.median_ttr_days, 15.5, 'death days 2 and 29');
  assert.equal(stats.median_peak_x, 1, 'peaks 1, 1, 1, 2');
  assert.equal(stats.median_dd_pct, 36.3, 'drawdowns 0 and 72.5');
  assert.deepEqual(stats.curve, [
    { day: 1, alive_pct: 100 },
    { day: 3, alive_pct: 75 },
    { day: 7, alive_pct: 75 },
    { day: 14, alive_pct: 75 },
    { day: 30, alive_pct: 50 },
  ]);

  const overall = overallStats(pools);
  assert.equal(overall.pools, 5);
  assert.equal(overall.alive30_pct, 50);
  assert.equal(overall.rug_rate_30d_pct, 50);
  // The curve never rises: the dead do not come back.
  for (let i = 1; i < overall.curve.length; i++) {
    assert.ok(overall.curve[i].alive_pct <= overall.curve[i - 1].alive_pct);
  }
});

test('the sample generator is deterministic and parses as a study input', () => {
  const a = JSON.stringify(buildSample(20261207, '2026-12-07'));
  const b = JSON.stringify(buildSample(20261207, '2026-12-07'));
  assert.equal(a, b, 'same seed builds the same bytes');
  const c = JSON.stringify(buildSample(1, '2026-12-07'));
  assert.notEqual(a, c, 'a different seed builds different bytes');
  const input = parseStudyInput(a);
  assert.equal(input.source, 'SAMPLE');
  assert.equal(input.pools.length, 870, '580 in 30d cohorts + 290 in 7d cohorts');
  assert.equal(input.pools.filter((p) => p.cohort === '30d').length, 580);
  assert.equal(input.pools.filter((p) => p.cohort === '7d').length, 290);
  for (const p of input.pools) {
    assert.ok(p.reserve_in_usd >= 100, `${p.pool_address} reserve ${p.reserve_in_usd} is below the cohort floor`);
    assert.equal(p.closes.length, p.cohort === '7d' ? 8 : 31);
  }
  assert.throws(() => parseStudyInput('not json'), /not JSON/);
  assert.throws(() => parseStudyInput('{"source":"LIVE"}'), /source_detail/);
  assert.throws(() => parseStudyInput(JSON.stringify({ ...input, pools: [] })), /no pools/);
  const bad = JSON.parse(a);
  bad.pools[0].closes = bad.pools[0].closes.slice(0, 5);
  assert.throws(() => parseStudyInput(JSON.stringify(bad)), /closes/);
});

test('the sample study passes its own gate and the board ranks by implied value', () => {
  const input = parseStudyInput(JSON.stringify(buildSample()));
  const study = buildStudy(input);
  assert.equal(studyIssue(study), null);
  assert.equal(study.source, 'SAMPLE');
  assert.equal(study.launchpads.length, 6);
  assert.ok(study.survivors.length > 0 && study.survivors.length <= 100);
  assert.ok(study.overall.alive30_pct > 0 && study.overall.alive30_pct < 100, `overall alive ${study.overall.alive30_pct}%`);
  assert.ok(study.overall.rug_rate_30d_pct > 0, `overall rug rate ${study.overall.rug_rate_30d_pct}%`);
  for (let i = 0; i < study.survivors.length; i++) assert.equal(study.survivors[i].rank, i + 1);
  for (let i = 1; i < study.survivors.length; i++) {
    assert.ok(study.survivors[i].implied_value_usd <= study.survivors[i - 1].implied_value_usd, 'board is not in implied-value order');
  }
  // Every survivor really survived: price held and reserve remains.
  for (const r of study.survivors) {
    assert.ok(r.reserve_in_usd >= 1000, `${r.pool_address} reserve ${r.reserve_in_usd}`);
    assert.ok(r.days_alive === 30);
  }
  // The peer multiples actually differ per launchpad: the widened 30x cap does not bind.
  assert.ok(new Set(study.peers.map((p) => p.multiple)).size >= 2, 'per-launchpad multiples do not differ');
  assert.ok(study.peers.every((p) => p.multiple < 30), 'a multiple sits on the 30x cap');
  assert.ok(study.global_median > 0.25, `global FDV/reserve median ${study.global_median}x is in protocol territory, not token territory`);
  const script = dataScript(study);
  assert.ok(script.includes('"source":"SAMPLE"'));
  assert.ok(!script.includes('"source":"LIVE"'));
});

test('the peer-multiple model prices survivors and shrinks a lonely peer', () => {
  const mk = (fdv, reserve) => toProtocol(pool({
    pool_address: `pool-${fdv}-${reserve}`,
    fdv_usd: fdv,
    reserve_in_usd: reserve,
    closes: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  }), '2026-12-07');
  const three = [mk(100000, 50000), mk(10000, 50000), mk(5000, 50000)];
  const pricing = peerPricing(three);
  assert.equal(pricing.globalMedian, 0.2, 'ratios 2.0, 0.2, 0.1');
  const v = impliedValue(three[0], '2026-12-07', pricing);
  assert.equal(v.peerMultiple, 0.2);
  assert.equal(v.peerCount, 3);
  // base 50000 x 0.2 = 10000, growth flat, maturity 30d: 0.75 + 30/1460 x 0.25 = 0.755137.
  assert.equal(v.implied, 7551, `implied ${v.implied}`);
  // A lone peer at 2.975x is shrunk toward the 0.2x global median, never the raw median.
  const lonely = [mk(297500, 100000), mk(20000, 100000), mk(20000, 100000), mk(20000, 100000), mk(20000, 100000), mk(20000, 100000)];
  const pricing2 = peerPricing(lonely.map((p, i) => (i === 0 ? { ...p, category: 'lonely-pad' } : p)));
  const entry = pricing2.byCategory.get('lonely-pad');
  assert.ok(entry && Math.abs(entry.multiple - pricing2.globalMedian) < Math.abs((entry.median ?? 0) - pricing2.globalMedian));
  assert.ok(entry.multiple >= MODEL.peer_multiple_floor && entry.multiple <= MODEL.peer_multiple_cap);
});

/** The page's pure block, extracted and run in a sandbox, as the dashboard runs it. */
function pagePure() {
  const src = readFileSync(join(root, 'dashboard', 'app.js'), 'utf8');
  const start = src.indexOf('// __PURE_START__');
  const end = src.indexOf('// __PURE_END__');
  assert.ok(start >= 0 && end > start, 'app.js carries no pure block');
  const block = src.slice(start, end);
  const sandbox = { Intl, Math, JSON };
  vm.createContext(sandbox);
  const fn = vm.runInContext(`(function () { ${block} return { fmtUsd, fmtPct, fmtAge, impliedOf, riskFlags, curvePoints }; })`, sandbox);
  return fn();
}

test("the page's mirror recomputes every survivor exactly", () => {
  const input = parseStudyInput(JSON.stringify(buildSample()));
  const study = buildStudy(input);
  const page = pagePure();
  for (const row of study.survivors) {
    const recomputed = page.impliedOf(row, study.model);
    assert.equal(recomputed, row.implied_value_usd, `${row.pool_address}: page recomputes ${recomputed}, board carries ${row.implied_value_usd}`);
    const flags = page.riskFlags(row);
    assert.ok(flags.length >= 1, `${row.pool_address} has no risk flags`);
  }
  // The curve mapper: day 1 at 100% is the top-left, day 30 at 50% is bottom-right middle.
  assert.equal(page.curvePoints([{ day: 1, alive_pct: 100 }, { day: 30, alive_pct: 50 }], 720, 240), '24.0,0.0 720.0,120.0');
  assert.equal(page.fmtUsd(1500000), '$1.5M');
  assert.equal(page.fmtPct(-12.34), '-12.3%');
});

test('the study gate refuses a board with no survivors', () => {
  const rugCloses = [1, 0.5, 0.04];
  while (rugCloses.length < 31) rugCloses.push(0.02);
  const input = {
    source: 'SAMPLE',
    source_detail: 'test',
    as_of: '2026-12-07',
    network: 'solana',
    pools: [pool({ closes: rugCloses })],
  };
  const study = buildStudy(parseStudyInput(JSON.stringify(input)));
  assert.equal(study.survivors.length, 0);
  assert.match(studyIssue(study) ?? '', /no survivor/);
});

test('the fetcher builds the right CoinGecko URLs and maps OHLCV to days', () => {
  const mf = megafilterUrl('https://pro-api.coingecko.com/api/v3', { dex: 'pump-fun', ageMinH: 720, ageMaxH: 744, page: 2 });
  assert.ok(mf.includes('/onchain/pools/megafilter'), mf);
  assert.ok(mf.includes('networks=solana'), mf);
  assert.ok(mf.includes('dexes=pump-fun'), mf);
  assert.ok(mf.includes('pool_created_hour_min=720'), mf);
  assert.ok(mf.includes('pool_created_hour_max=744'), mf);
  assert.ok(mf.includes('reserve_in_usd_min=100'), mf);
  assert.ok(mf.includes('sort=pool_created_at_desc'), mf);
  const oh = ohlcvUrl('https://pro-api.coingecko.com/api/v3', 'POOLADDR', 31);
  assert.equal(oh, 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/POOLADDR/ohlcv/day?aggregate=1&limit=31&currency=usd');
  // OHLCV rows are [timestamp, open, high, low, close, volume], newest first.
  const created = '2026-11-07T12:00:00Z';
  const base = Date.parse(created) / 1000;
  const list = [
    [base + 2 * 86400, 1.1, 1.2, 1.0, 1.15, 100],
    [base + 0 * 86400, 1.0, 1.1, 0.9, 1.05, 50],
  ];
  const closes = closesFromOhlcv(list, created, 2);
  assert.deepEqual(closes, [1.05, null, 1.15], 'day 1 has no candle');
});
