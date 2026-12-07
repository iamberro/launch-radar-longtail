// Launch Radar: Long Tail Survival Edition — the survival study.
//
// A cohort is every pool created inside one 24-hour window on one Solana launch venue
// (a CoinGecko dex id), with at least $100 of reserve at fetch time. Each pool carries its
// daily closes from creation day to the end of its window, so every metric below is read out
// of the pool's own price history — nothing is typed in by hand.
//
// Definitions (the methodology panel states them in plain words too):
//   launch price   the pool's close on its creation day (closes[0]); when that candle is
//                  missing, the first non-null close after creation.
//   alive on day d the resolved close on day d is at least ALIVE_FRACTION (5%) of the launch
//                  price. A missing candle carries the last known close forward; a pool with
//                  no close on or before day d is dead from day d.
//   death day      the first day the resolved close falls below 5% of launch; null when the
//                  pool never does inside its window (a censored survivor).
//   rug            a pool whose death day falls inside its window.
//   peak multiple  the highest daily close inside the window, divided by the launch price.
//   drawdown       1 - last close / highest close, for survivors.
//   survival curve the Kaplan-Meier share alive at days 1, 3, 7, 14 and 30 of the 30-day cohort.
//
// The final alive check (day 7 / day 30) additionally requires current reserve >= $1,000:
// a pool can keep a stale price with no liquidity behind it, and the study counts that as dead.

import { MODEL, MODEL_VERSION, ageDays, impliedValue, peerPricing, round4, type ModelConstants, type SnapshotProtocol } from './model.ts';

/** A pool's daily closes live on its creation-day window: index 0 is creation day. */
export type CohortWindow = '7d' | '30d';

/** One pool in a cohort, with its own price history. */
export interface PoolRecord {
  pool_address: string;
  token_address: string;
  token_name: string;
  token_symbol: string;
  launchpad: string;
  cohort: CohortWindow;
  pool_created_at: string;
  launch_price_usd: number;
  fdv_usd: number;
  reserve_in_usd: number;
  closes: (number | null)[];
}

/** The dataset one build scores: pools plus where they came from. */
export interface StudyInput {
  source: 'SAMPLE' | 'LIVE';
  source_detail: string;
  as_of: string;
  network: string;
  pools: PoolRecord[];
}

/** The model this study scores with: Launch Radar's constants, except the peer-multiple
 * cap, widened from 3.00 to 30. Protocol mcap/TVL centres near 0.2x; token FDV/reserve
 * centres near 5x (a memecoin's FDV runs far above its pool's liquidity), so the old cap
 * would bind on every launchpad and the multiples could not differ. The formula, the
 * shrinkage prior (5) and the floor (0.02) are unchanged. */
export const SURVIVAL_MODEL: ModelConstants = { ...MODEL, peer_multiple_cap: 30 };

/** The days the survival curve reports. */
export const CURVE_DAYS = [1, 3, 7, 14, 30] as const;

/** A pool counts as alive while its price holds at least this share of launch. */
export const ALIVE_FRACTION = 0.05;

/** A pool joins a cohort only with at least this much reserve at fetch time. */
export const COHORT_RESERVE_MIN_USD = 100;

/** The final alive check also needs this much reserve left: no liquidity, no life. */
export const ALIVE_RESERVE_MIN_USD = 1000;

/** The most survivors the board carries, by implied value. */
export const SURVIVOR_ROWS = 100;

/** Why an input document is not one this study can score. */
export class StudyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudyError';
  }
}

/** The launch price: creation-day close, or the first non-null close after it. */
export function launchPriceOf(pool: PoolRecord): number | null {
  for (const c of pool.closes) {
    if (c !== null && Number.isFinite(c) && c > 0) return c;
  }
  return null;
}

/**
 * The close a pool resolves to on day `d`: the candle covering day d, or the last known close
 * carried forward when that day has no candle. Null when the pool has no close on or before d.
 */
export function closeOnDay(pool: PoolRecord, day: number): number | null {
  let last: number | null = null;
  for (let i = 0; i <= day && i < pool.closes.length; i++) {
    const c = pool.closes[i];
    if (c !== null && Number.isFinite(c) && c > 0) last = c;
  }
  return last;
}

/** Whether the pool is alive on day `d` by price alone. */
export function aliveOnDay(pool: PoolRecord, day: number): boolean {
  const launch = launchPriceOf(pool);
  if (launch === null) return false;
  const close = closeOnDay(pool, day);
  if (close === null) return false;
  return close >= launch * ALIVE_FRACTION;
}

/** Whether the pool is alive at the end of its window: price holds AND liquidity remains. */
export function aliveAtEnd(pool: PoolRecord): boolean {
  const window = pool.cohort === '7d' ? 7 : 30;
  return aliveOnDay(pool, window) && pool.reserve_in_usd >= ALIVE_RESERVE_MIN_USD;
}

/** The first day the pool's price falls below 5% of launch, or null when it never does. */
export function deathDay(pool: PoolRecord): number | null {
  const window = pool.cohort === '7d' ? 7 : 30;
  const launch = launchPriceOf(pool);
  if (launch === null) return 0;
  for (let d = 1; d <= window; d++) {
    const close = closeOnDay(pool, d);
    if (close === null) return d;
    if (close < launch * ALIVE_FRACTION) return d;
  }
  return null;
}

/** The highest daily close inside the window, divided by the launch price. */
export function peakMultiple(pool: PoolRecord): number | null {
  const launch = launchPriceOf(pool);
  if (launch === null) return null;
  let peak = 0;
  for (const c of pool.closes) {
    if (c !== null && Number.isFinite(c) && c > peak) peak = c;
  }
  if (peak <= 0) return null;
  return peak / launch;
}

/** 1 - last close / highest close, for a pool that is still alive at the end. */
export function drawdownFromPeak(pool: PoolRecord): number | null {
  const peak = peakMultiple(pool);
  const launch = launchPriceOf(pool);
  if (peak === null || launch === null) return null;
  const window = pool.cohort === '7d' ? 7 : 30;
  const last = closeOnDay(pool, window);
  if (last === null) return null;
  const peakPrice = peak * launch;
  if (peakPrice <= 0) return null;
  return Math.max(0, 1 - last / peakPrice);
}

/** The median of numbers, or null when there are none. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The share of `pools` satisfying `fn`, as a percentage rounded to one decimal. */
function pct(pools: PoolRecord[], fn: (p: PoolRecord) => boolean): number {
  if (pools.length === 0) return 0;
  return Math.round((pools.filter(fn).length / pools.length) * 1000) / 10;
}

/** One launchpad's survival numbers, across both cohorts. */
export interface LaunchpadStats {
  launchpad: string;
  n7: number;
  n30: number;
  alive7_pct: number;
  alive7_30_pct: number;
  alive30_pct: number;
  above_launch_7d_pct: number;
  above_launch_30d_pct: number;
  rug_rate_30d_pct: number;
  median_ttr_days: number | null;
  median_peak_x: number | null;
  median_dd_pct: number | null;
  curve: { day: number; alive_pct: number }[];
}

/** The pooled numbers across every launchpad. */
export type OverallStats = Omit<LaunchpadStats, 'launchpad'> & { pools: number };

/** One row of the survivors board: a 30-day pool still alive, priced by the peer model. */
export interface SurvivorRow {
  rank: number;
  pool_address: string;
  token_address: string;
  token_name: string;
  token_symbol: string;
  launchpad: string;
  pool_created_at: string;
  age_days: number | null;
  fdv_usd: number;
  reserve_in_usd: number;
  launch_price_usd: number;
  last_price_usd: number | null;
  change_30d_pct: number | null;
  peak_multiple: number | null;
  drawdown_pct: number | null;
  days_alive: number;
  implied_value_usd: number;
  peer_multiple: number;
  peer_count: number;
  growth_multiplier: number;
  maturity_multiplier: number;
}

/** One launchpad's peer pricing, for the dashboard's methodology table. */
export interface PeerStat {
  category: string;
  peers: number;
  median: number | null;
  multiple: number;
}

/** Everything the dashboard renders. */
export interface SurvivalData {
  as_of: string;
  source: 'SAMPLE' | 'LIVE';
  source_detail: string;
  network: string;
  model: ModelConstants;
  model_version: string;
  thresholds: { alive_fraction: number; cohort_reserve_min_usd: number; alive_reserve_min_usd: number };
  launchpads: LaunchpadStats[];
  overall: OverallStats;
  survivors: SurvivorRow[];
  peers: PeerStat[];
  global_median: number;
}

/** The Kaplan-Meier curve of one cohort: the share alive at each of CURVE_DAYS. Death absorbs: a pool whose price fell below 5% of launch on or before `day` stays dead in the curve even if its price later bounces back (the point-in-time aliveOnDay test would let the dead come back and the curve rise). */
export function survivalCurve(pools: PoolRecord[]): { day: number; alive_pct: number }[] {
  return CURVE_DAYS.map((day) => ({
    day,
    alive_pct: pct(pools, (p) => {
      const dd = deathDay(p);
      return dd === null || dd > day;
    }),
  }));
}

/** One launchpad's numbers from its two cohorts. */
export function launchpadStats(launchpad: string, pools: PoolRecord[]): LaunchpadStats {
  const c7 = pools.filter((p) => p.launchpad === launchpad && p.cohort === '7d');
  const c30 = pools.filter((p) => p.launchpad === launchpad && p.cohort === '30d');
  const rugs = c30.map(deathDay).filter((d): d is number => d !== null);
  const peaks = c30.map(peakMultiple).filter((v): v is number => v !== null);
  const dds = c30.filter(aliveAtEnd).map(drawdownFromPeak).filter((v): v is number => v !== null);
  const medTtr = median(rugs);
  const medPeak = median(peaks);
  const medDd = median(dds);
  return {
    launchpad,
    n7: c7.length,
    n30: c30.length,
    alive7_pct: pct(c7, (p) => aliveAtEnd(p)),
    alive7_30_pct: pct(c30, (p) => aliveOnDay(p, 7)),
    alive30_pct: pct(c30, (p) => aliveAtEnd(p)),
    above_launch_7d_pct: pct(c30, (p) => {
      const launch = launchPriceOf(p);
      const close = closeOnDay(p, 7);
      return launch !== null && close !== null && close >= launch;
    }),
    above_launch_30d_pct: pct(c30, (p) => {
      const launch = launchPriceOf(p);
      const close = closeOnDay(p, 30);
      return launch !== null && close !== null && close >= launch;
    }),
    rug_rate_30d_pct: pct(c30, (p) => deathDay(p) !== null),
    median_ttr_days: medTtr,
    median_peak_x: medPeak === null ? null : round4(medPeak),
    median_dd_pct: medDd === null ? null : Math.round(medDd * 1000) / 10,
    curve: survivalCurve(c30),
  };
}

/** The pooled numbers across every launchpad. */
export function overallStats(pools: PoolRecord[]): OverallStats {
  const c7 = pools.filter((p) => p.cohort === '7d');
  const c30 = pools.filter((p) => p.cohort === '30d');
  const rugs = c30.map(deathDay).filter((d): d is number => d !== null);
  const peaks = c30.map(peakMultiple).filter((v): v is number => v !== null);
  const dds = c30.filter(aliveAtEnd).map(drawdownFromPeak).filter((v): v is number => v !== null);
  const medTtr = median(rugs);
  const medPeak = median(peaks);
  const medDd = median(dds);
  return {
    pools: pools.length,
    n7: c7.length,
    n30: c30.length,
    alive7_pct: pct(c7, (p) => aliveAtEnd(p)),
    alive7_30_pct: pct(c30, (p) => aliveOnDay(p, 7)),
    alive30_pct: pct(c30, (p) => aliveAtEnd(p)),
    above_launch_7d_pct: pct(c30, (p) => {
      const launch = launchPriceOf(p);
      const close = closeOnDay(p, 7);
      return launch !== null && close !== null && close >= launch;
    }),
    above_launch_30d_pct: pct(c30, (p) => {
      const launch = launchPriceOf(p);
      const close = closeOnDay(p, 30);
      return launch !== null && close !== null && close >= launch;
    }),
    rug_rate_30d_pct: pct(c30, (p) => deathDay(p) !== null),
    median_ttr_days: medTtr,
    median_peak_x: medPeak === null ? null : round4(medPeak),
    median_dd_pct: medDd === null ? null : Math.round(medDd * 1000) / 10,
    curve: survivalCurve(c30),
  };
}

/**
 * A surviving token as a protocol-shaped record for the peer model: its pool's reserve stands
 * in for TVL, its FDV stands in for market cap, the launchpad stands in for the category,
 * and the 30-day price change stands in for the seven-day TVL change.
 */
export function toProtocol(pool: PoolRecord, asOf: string): SnapshotProtocol {
  const launch = launchPriceOf(pool);
  const last = closeOnDay(pool, 30);
  const change = launch !== null && last !== null ? ((last - launch) / launch) * 100 : null;
  return {
    slug: pool.pool_address,
    name: pool.token_name,
    category: pool.launchpad,
    chains: ['Solana'],
    tvl_usd: pool.reserve_in_usd,
    change_7d: change,
    mcap_usd: pool.fdv_usd,
    listed_at: pool.pool_created_at.slice(0, 10),
    gecko_id: null,
    symbol: pool.token_symbol,
  };
}

/** The survivors board: 30-day pools still alive, ranked by implied value. */
export function survivorBoard(input: StudyInput, model: ModelConstants = SURVIVAL_MODEL): { rows: SurvivorRow[]; peers: PeerStat[]; globalMedian: number } {
  const alive = input.pools.filter((p) => p.cohort === '30d' && aliveAtEnd(p));
  const protocols = alive.map((p) => toProtocol(p, input.as_of));
  const pricing = peerPricing(protocols, model);
  const scored = alive.map((pool) => {
    const protocol = toProtocol(pool, input.as_of);
    const v = impliedValue(protocol, input.as_of, pricing, model);
    const launch = launchPriceOf(pool);
    const last = closeOnDay(pool, 30);
    const peak = peakMultiple(pool);
    const dd = drawdownFromPeak(pool);
    return { pool, v, launch, last, peak, dd };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || b.pool.reserve_in_usd - a.pool.reserve_in_usd || (a.pool.pool_address < b.pool.pool_address ? -1 : 1));
  const rows: SurvivorRow[] = scored.slice(0, SURVIVOR_ROWS).map((s, i) => ({
    rank: i + 1,
    pool_address: s.pool.pool_address,
    token_address: s.pool.token_address,
    token_name: s.pool.token_name,
    token_symbol: s.pool.token_symbol,
    launchpad: s.pool.launchpad,
    pool_created_at: s.pool.pool_created_at,
    age_days: ageDays(input.as_of, s.pool.pool_created_at.slice(0, 10)),
    fdv_usd: s.pool.fdv_usd,
    reserve_in_usd: s.pool.reserve_in_usd,
    launch_price_usd: s.launch ?? 0,
    last_price_usd: s.last,
    change_30d_pct: s.launch !== null && s.last !== null ? ((s.last - s.launch) / s.launch) * 100 : null,
    peak_multiple: s.peak === null ? null : round4(s.peak),
    drawdown_pct: s.dd === null ? null : Math.round(s.dd * 1000) / 10,
    days_alive: 30,
    implied_value_usd: s.v.implied,
    peer_multiple: s.v.peerMultiple,
    peer_count: s.v.peerCount,
    growth_multiplier: round4(s.v.growthMult),
    maturity_multiplier: round4(s.v.maturityMult),
  }));
  const peers: PeerStat[] = [...pricing.byCategory.entries()]
    .map(([category, v]) => ({ category, peers: v.peers, median: v.median === null ? null : round4(v.median), multiple: round4(v.multiple) }))
    .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : a.category > b.category ? 1 : 0));
  return { rows, peers, globalMedian: round4(pricing.globalMedian) };
}

/** Everything the dashboard renders, from the study input. */
export function buildStudy(input: StudyInput, model: ModelConstants = SURVIVAL_MODEL): SurvivalData {
  const launchpads = [...new Set(input.pools.map((p) => p.launchpad))].sort();
  const { rows, peers, globalMedian } = survivorBoard(input, model);
  return {
    as_of: input.as_of,
    source: input.source,
    source_detail: input.source_detail,
    network: input.network,
    model,
    model_version: MODEL_VERSION,
    thresholds: { alive_fraction: ALIVE_FRACTION, cohort_reserve_min_usd: COHORT_RESERVE_MIN_USD, alive_reserve_min_usd: ALIVE_RESERVE_MIN_USD },
    launchpads: launchpads.map((lp) => launchpadStats(lp, input.pools)),
    overall: overallStats(input.pools),
    survivors: rows,
    peers,
    global_median: globalMedian,
  };
}

/** The study input out of a file's text, refused unless it is the shape the study scores. */
export function parseStudyInput(text: string): StudyInput {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new StudyError('input is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new StudyError('input is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (o.source !== 'SAMPLE' && o.source !== 'LIVE') throw new StudyError('input has no source SAMPLE or LIVE');
  if (typeof o.source_detail !== 'string') throw new StudyError('input has no source_detail');
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new StudyError('input has no as_of date');
  if (typeof o.network !== 'string') throw new StudyError('input has no network');
  if (!Array.isArray(o.pools)) throw new StudyError('input has no pools array');
  if (o.pools.length === 0) throw new StudyError('input carries no pools');
  const pools = o.pools.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new StudyError(`pool ${i} is not an object`);
    const p = v as Record<string, unknown>;
    const bad = (why: string): StudyError => new StudyError(`pool ${i} ${why}`);
    if (typeof p.pool_address !== 'string' || p.pool_address.length === 0) throw bad('lacks a pool_address');
    if (typeof p.token_address !== 'string' || p.token_address.length === 0) throw bad('lacks a token_address');
    if (typeof p.token_name !== 'string' || p.token_name.length === 0) throw bad('lacks a token_name');
    if (typeof p.token_symbol !== 'string') throw bad('lacks a token_symbol');
    if (typeof p.launchpad !== 'string' || p.launchpad.length === 0) throw bad('lacks a launchpad');
    if (p.cohort !== '7d' && p.cohort !== '30d') throw bad('has no cohort 7d or 30d');
    if (typeof p.pool_created_at !== 'string' || Number.isNaN(Date.parse(p.pool_created_at))) throw bad('has no pool_created_at');
    if (typeof p.launch_price_usd !== 'number' || !Number.isFinite(p.launch_price_usd) || p.launch_price_usd <= 0) throw bad('has no launch_price_usd');
    if (typeof p.fdv_usd !== 'number' || !Number.isFinite(p.fdv_usd) || p.fdv_usd < 0) throw bad('has no fdv_usd');
    if (typeof p.reserve_in_usd !== 'number' || !Number.isFinite(p.reserve_in_usd) || p.reserve_in_usd < 0) throw bad('has no reserve_in_usd');
    if (!Array.isArray(p.closes)) throw bad('has no closes array');
    const expected = p.cohort === '7d' ? 8 : 31;
    if (p.closes.length !== expected) throw bad(`carries ${p.closes.length} closes for a ${p.cohort} cohort (expected ${expected})`);
    for (const c of p.closes) {
      if (c !== null && (typeof c !== 'number' || !Number.isFinite(c) || c <= 0)) throw bad('carries a bad close');
    }
    return {
      pool_address: p.pool_address,
      token_address: p.token_address,
      token_name: p.token_name,
      token_symbol: p.token_symbol,
      launchpad: p.launchpad,
      cohort: p.cohort as CohortWindow,
      pool_created_at: p.pool_created_at,
      launch_price_usd: p.launch_price_usd,
      fdv_usd: p.fdv_usd,
      reserve_in_usd: p.reserve_in_usd,
      closes: p.closes as (number | null)[],
    };
  });
  return { source: o.source as 'SAMPLE' | 'LIVE', source_detail: o.source_detail, as_of: o.as_of, network: o.network, pools };
}

/** Why a study is not one the dashboard will show, or null. */
export function studyIssue(data: SurvivalData): string | null {
  if (data.launchpads.length === 0) return 'the study names no launchpad';
  if (data.overall.pools === 0) return 'the study carries no pools';
  if (data.overall.n30 === 0) return 'the study carries no 30-day cohort';
  if (data.survivors.length === 0) return 'no survivor made the board: every 30-day pool died';
  const ranks = data.survivors.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `survivor rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < data.survivors.length; i++) {
    if (data.survivors[i]!.implied_value_usd > data.survivors[i - 1]!.implied_value_usd) return `survivor ${i + 1} outranks survivor ${i} on implied value`;
  }
  for (const lp of data.launchpads) {
    if (lp.curve.length !== CURVE_DAYS.length) return `${lp.launchpad} carries a short survival curve`;
    for (let i = 1; i < lp.curve.length; i++) {
      if (lp.curve[i]!.alive_pct > lp.curve[i - 1]!.alive_pct + 0.05) return `${lp.launchpad} survival curve rises: the dead do not come back`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(data: SurvivalData): string {
  return `window.SURVIVAL=${JSON.stringify(data)};\n`;
}
