// The peer-multiple model, carried over from Launch Radar (../token-radar/lib/model.ts).
//
// Launch Radar scored pre-token protocols by an implied value read out of the snapshot itself:
// the median mcap/TVL of the token-bearing protocols in the category, shrunk toward the global
// median when the category has few priced peers. This file keeps that arithmetic byte-for-byte
// (same constants, same shrinkage, same clamp) and only re-points it: a surviving long-tail
// token is scored as a protocol whose TVL is its pool's reserve and whose market cap is its FDV,
// with the launchpad in place of the category. The dashboard names the peers behind every
// multiple, exactly as Launch Radar did.
//
//   peerMultiple(category)  (n * catMedian + 5 * globalMedian) / (n + 5), clamped to [0.02, 3.00]
//   base       = reserve_usd x peerMultiple(launchpad)
//   growth     = clamp(change_30d_pct, -50, 100) per cent
//   growthMult = 1 + (growth / 100) x 0.5
//   maturity   = 0.75 + min(age_days, 1460) / 1460 x 0.25   (age unknown: 365 days)
//   implied    = max(1, round(base x growthMult x maturity))

/** A protocol-shaped record: the model scores anything that carries these ten fields. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The model's constants, as the dashboard states them and the methodology names them. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  peer_prior_weight: number;
  peer_multiple_floor: number;
  peer_multiple_cap: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -50,
  growth_cap: 100,
  maturity_floor: 0.75,
  maturity_range: 0.25,
  maturity_days: 1460,
  unknown_age_days: 365,
  peer_prior_weight: 5,
  peer_multiple_floor: 0.02,
  peer_multiple_cap: 3.0,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'longtail-survival-1';

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The median of a sorted array, or null when it is empty. */
function medianOf(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/**
 * The market's price for a dollar of reserve, read out of the dataset: every surviving token
 * with an FDV and a reserve contributes its FDV/reserve ratio. Per launchpad the median of
 * those ratios, shrunk toward the global median with a prior of `prior` peers so a launchpad
 * with one noisy survivor does not set the price on its own. Clamped to a sane band.
 */
export function peerPricing(protocols: SnapshotProtocol[], model: ModelConstants = MODEL): {
  globalMedian: number;
  byCategory: Map<string, { peers: number; median: number | null; multiple: number }>;
} {
  const priced = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const globalRatios = priced.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
  const globalMedian = medianOf(globalRatios) ?? 0.25;
  const byCategory = new Map<string, { peers: number; median: number | null; multiple: number }>();
  const cats = new Map<string, number[]>();
  for (const p of priced) {
    const key = p.category ?? 'Other';
    const list = cats.get(key) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    cats.set(key, list);
  }
  for (const [cat, ratios] of cats) {
    ratios.sort((a, b) => a - b);
    const catMedian = medianOf(ratios);
    const n = ratios.length;
    const raw = catMedian === null ? globalMedian : (n * catMedian + model.peer_prior_weight * globalMedian) / (n + model.peer_prior_weight);
    const multiple = Math.min(model.peer_multiple_cap, Math.max(model.peer_multiple_floor, raw));
    byCategory.set(cat, { peers: n, median: catMedian, multiple });
  }
  return { globalMedian, byCategory };
}

/** The peer multiple one category is scored with: its shrunk median, or the global median. */
export function peerMultipleFor(category: string | null, pricing: ReturnType<typeof peerPricing>, model: ModelConstants = MODEL): {
  multiple: number;
  peers: number;
  categoryMedian: number | null;
} {
  const entry = pricing.byCategory.get(category ?? 'Other');
  if (entry === undefined) {
    return { multiple: Math.min(model.peer_multiple_cap, Math.max(model.peer_multiple_floor, pricing.globalMedian)), peers: 0, categoryMedian: null };
  }
  return { multiple: entry.multiple, peers: entry.peers, categoryMedian: entry.median };
}

/** The three multipliers and the implied value one record gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  pricing: ReturnType<typeof peerPricing>,
  model: ModelConstants = MODEL,
): {
  implied: number;
  peerMultiple: number;
  peerCount: number;
  categoryMedian: number | null;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const peer = peerMultipleFor(protocol.category, pricing, model);
  // The multiple is rounded to four decimals before it prices anything: the board, the dashboard
  // and the methodology table all read the same number, so the page's recomputation of a row
  // lands on the exact implied value board.json carries.
  const peerMultiple = round4(peer.multiple);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const base = protocol.tvl_usd * peerMultiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult));
  return { implied, peerMultiple, peerCount: peer.peers, categoryMedian: peer.categoryMedian, growthPct, growthMult, maturityMult, age };
}

export const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
