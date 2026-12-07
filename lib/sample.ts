// The sample generator: deterministic synthetic cohorts for the dashboard to render
// end-to-end before the CoinGecko Analyst key arrives.
//
// THIS IS NOT REAL MARKET DATA. Every pool below is invented by a seeded PRNG: the
// launchpad profiles (rug probability, typical rug day) are the generator's design, chosen
// to exercise every metric — rugs, slow bleeds, survivors, mooners — not measurements of
// any real launchpad. The dashboard and the README label the dataset SAMPLE on every view,
// and the study input carries source_detail saying so. When the Analyst key lands,
// tools/fetch.mjs replaces this file with live pools and the label flips to LIVE.
//
// Determinism: the same seed builds the same bytes. Tests assert it.

import type { PoolRecord, StudyInput } from './survival.ts';

/** mulberry32: a small seeded PRNG, so the sample is reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One launchpad's synthetic survival profile: the generator's design, not a measurement. */
export interface LaunchpadProfile {
  dex: string;
  label: string;
  n30: number;
  n7: number;
  rugProb: number;
  rugDayMedian: number;
  moonProb: number;
}

export const SAMPLE_LAUNCHPADS: LaunchpadProfile[] = [
  { dex: 'pump-fun', label: 'Pump.fun', n30: 120, n7: 60, rugProb: 0.55, rugDayMedian: 2, moonProb: 0.08 },
  { dex: 'pumpswap', label: 'PumpSwap', n30: 100, n7: 50, rugProb: 0.5, rugDayMedian: 3, moonProb: 0.1 },
  { dex: 'raydium-launchlab', label: 'Raydium LaunchLab', n30: 120, n7: 60, rugProb: 0.4, rugDayMedian: 4, moonProb: 0.12 },
  { dex: 'boop-fun', label: 'Boop.fun', n30: 100, n7: 50, rugProb: 0.45, rugDayMedian: 3, moonProb: 0.1 },
  { dex: 'meteora-dbc', label: 'Meteora DBC', n30: 80, n7: 40, rugProb: 0.3, rugDayMedian: 6, moonProb: 0.15 },
  { dex: 'heaven', label: 'Heaven', n30: 60, n7: 30, rugProb: 0.35, rugDayMedian: 5, moonProb: 0.12 },
];

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const NAME_A = ['Moon', 'Turbo', 'Pepe', 'Doge', 'Quantum', 'Neon', 'Solar', 'Lunar', 'Cosmic', 'Hyper', 'Turbo', 'Mega', 'Ultra', 'Astro', 'Pixel', 'Retro', 'Cyber', 'Magic', 'Golden', 'Silver'];
const NAME_B = ['Cat', 'Frog', 'Coin', 'Inu', 'AI', 'Bot', 'Degen', 'Whale', 'Rocket', 'Floki', 'Shiba', 'Panda', 'Tiger', 'Dragon', 'Wizard', 'Knight', 'Pirate', 'Ninja', 'Ghost', 'Ape'];

const round6 = (n: number): number => Number(n.toPrecision(6));

function fakeAddress(rng: () => number, suffix = ''): string {
  const len = 44 - suffix.length;
  let s = '';
  for (let i = 0; i < len; i++) s += BASE58[Math.floor(rng() * BASE58.length)];
  return s + suffix;
}

function logUniform(rng: () => number, lo: number, hi: number): number {
  return Math.pow(10, lo + rng() * (hi - lo));
}

/** A geometric-ish rug day: median near `median`, never past `window`. */
function rugDay(rng: () => number, median: number, window: number): number {
  // Exponential with median `median`: -median * ln(1 - u) / ln(2).
  const d = Math.max(1, Math.round((-median * Math.log(1 - rng())) / Math.LN2));
  return Math.min(d, window);
}

type Fate = 'rug' | 'bleed' | 'survivor' | 'mooner';

/** One pool's daily closes (index 0 = creation day), from its fate. */
function pricePath(rng: () => number, launch: number, fate: Fate, rugAt: number, window: number): (number | null)[] {
  const closes: (number | null)[] = [round6(launch)];
  let price = launch;
  let reverting = false;
  for (let d = 1; d <= window; d++) {
    if (fate === 'rug') {
      if (d < rugAt) {
        // Pre-rug: noisy drift up with occasional spikes — the pump before the dump.
        const spike = rng() < 0.1 ? 1 + rng() * 6 : 1;
        price = price * (1 + (rng() - 0.42) * 0.7) * spike;
        if (price > launch * 60) price = launch * 60;
      } else if (d === rugAt) {
        price = launch * (0.01 + rng() * 0.03);
      } else {
        price = launch * (0.012 + rng() * 0.018);
      }
    } else if (fate === 'bleed') {
      price = price * (1 - 0.1 - rng() * 0.06);
    } else if (fate === 'mooner') {
      price = price * (1 + 0.05 + rng() * 0.22);
    } else {
      // Survivor: gentle bleed with up-days and spikes that give most of it back —
      // the peak runs above launch, the close usually does not.
      let factor = 1 - 0.04 + rng() * 0.06;
      if (reverting) {
        factor *= 0.55 + rng() * 0.15;
        reverting = false;
      } else if (rng() < 0.04) {
        factor *= 1.5 + rng();
        reverting = true;
      }
      price = price * factor;
      if (price > launch * 60) price = launch * 60;
    }
    if (price <= 0) price = launch * 0.01;
    closes.push(round6(price));
  }
  return closes;
}

function buildPool(rng: () => number, profile: LaunchpadProfile, cohort: '7d' | '30d', asOf: string, index: number): PoolRecord {
  const window = cohort === '7d' ? 7 : 30;
  const created = new Date(`${asOf}T12:00:00Z`);
  created.setUTCDate(created.getUTCDate() - (window + 1) - Math.floor(rng() * 1));
  created.setUTCHours(Math.floor(rng() * 24), Math.floor(rng() * 60), 0, 0);
  const launch = logUniform(rng, -7, -3);
  const roll = rng();
  let fate: Fate = 'survivor';
  if (roll < profile.rugProb) fate = 'rug';
  else if (roll < profile.rugProb + 0.25) fate = 'bleed';
  // Mooners are a share of the SURVIVORS, not of all pools: a mooner share of all pools
  // would make mooners a third of the survivors and the median survivor a mooner.
  else if (rng() < profile.moonProb) fate = 'mooner';
  const rugAt = fate === 'rug' ? rugDay(rng, profile.rugDayMedian, window) : window + 1;
  const closes = pricePath(rng, launch, fate, rugAt, window);
  const last = closes[closes.length - 1]!;
  const launchFdv = logUniform(rng, 3.7, 6.5);
  const launchReserve = logUniform(rng, 3.7, 5.3);
  const dead = fate === 'rug' || fate === 'bleed';
  // Dead pools keep a little reserve (the SOL side of a rugged pool does not vanish), but
  // never below the cohort's $100 inclusion floor, so the sample obeys the same rule as live.
  const reserve = dead ? Math.max(120, launchReserve * (0.005 + rng() * 0.015)) : launchReserve * (0.5 + rng());
  const name = `${NAME_A[Math.floor(rng() * NAME_A.length)]} ${NAME_B[Math.floor(rng() * NAME_B.length)]} ${index + 1}`;
  const symbol = name.replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase() || 'TKN';
  // Real pump.fun mints end in "pump"; the sample keeps that tell for pump venues.
  const suffix = profile.dex === 'pump-fun' || profile.dex === 'pumpswap' ? 'pump' : '';
  return {
    pool_address: fakeAddress(rng),
    token_address: fakeAddress(rng, suffix),
    token_name: name,
    token_symbol: symbol,
    launchpad: profile.dex,
    cohort,
    pool_created_at: created.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    launch_price_usd: round6(launch),
    fdv_usd: round6(launchFdv * (last / launch)),
    reserve_in_usd: round6(reserve),
    closes,
  };
}

/** The deterministic sample study: 580 pools in the 30-day cohorts, 290 in the 7-day ones. */
export function buildSample(seed = 20261207, asOf = '2026-12-07'): StudyInput {
  const rng = mulberry32(seed);
  const pools: PoolRecord[] = [];
  let index = 0;
  for (const profile of SAMPLE_LAUNCHPADS) {
    for (let i = 0; i < profile.n30; i++) pools.push(buildPool(rng, profile, '30d', asOf, index++));
    for (let i = 0; i < profile.n7; i++) pools.push(buildPool(rng, profile, '7d', asOf, index++));
  }
  return {
    source: 'SAMPLE',
    source_detail: `SAMPLE — synthetic pools from a seeded generator (seed ${seed}). NOT real market data. Run tools/fetch.mjs with a CoinGecko Analyst key for the live study.`,
    as_of: asOf,
    network: 'solana',
    pools,
  };
}
