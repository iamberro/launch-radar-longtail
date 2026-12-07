// The data layer: fetches real Solana pool data from the CoinGecko onchain API.
//
// Two modes. The key is NEVER in code: analyst mode reads it from COINGECKO_API_KEY only.
//
//   free mode (no key — works now):
//     node tools/fetch.mjs --mode free
//     CoinGecko Demo API new_pools (past 48h, keyless) + GeckoTerminal dex list and
//     pool OHLCV (keyless). Writes data/live-48h.json: a snapshot of the newest pools,
//     NOT a cohort study — the free endpoints expose no creation-date filter, so true
//     7d/30d cohorts cannot be built without the Analyst key. The snapshot proves the
//     live path end to end (real pools, real dex ids, real prices) and smoke-tests the
//     refresh pipeline.
//
//   analyst mode (needs the hackathon Analyst key, claimed via the access form by 12 Dec):
//     COINGECKO_API_KEY=<key> node tools/fetch.mjs --mode analyst
//     Pro API megafilter (pool_age_min/max + sort=pool_created_at_desc, per dex) builds
//     true 7d and 30d cohorts, then pool OHLCV fills each pool's daily closes.
//     Writes data/live-cohorts.json, a study input main.ts scores directly.
//
// Verified free endpoints (7 Dec 2026, no key): new_pools works; /pools (top) and /dexes
// on the CoinGecko Demo API return 401 without a key — free mode uses GeckoTerminal for
// those. Megafilter is Analyst-plan only (Pro API base).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'));

const DEMO = config.api.demo_base;
const PRO = config.api.pro_base;
const GT = config.api.geckoterminal_base;
const NETWORK = config.network;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

/** One retry after a pause: the keyless endpoints rate-limit in bursts. */
async function getJsonRetry(url, headers = {}) {
  try {
    return await getJson(url, headers);
  } catch (err) {
    await sleep(5000);
    return getJson(url, headers);
  }
}

/** The megafilter request for one dex and one cohort window (pure: unit-tested). */
export function megafilterUrl(base, { dex, ageMinH, ageMaxH, page = 1, reserveMinUsd = 100 }) {
  const q = new URLSearchParams({
    page: String(page),
    networks: NETWORK,
    dexes: dex,
    pool_created_hour_min: String(ageMinH),
    pool_created_hour_max: String(ageMaxH),
    reserve_in_usd_min: String(reserveMinUsd),
    sort: 'pool_created_at_desc',
    include: 'base_token',
  });
  return `${base}/onchain/pools/megafilter?${q.toString()}`;
}

/** The daily OHLCV request for one pool (pure: unit-tested). */
export function ohlcvUrl(base, poolAddress, limit) {
  return `${base}/onchain/networks/${NETWORK}/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=${limit}&currency=usd`;
}

/** Daily closes from an OHLCV list: index 0 is creation day, missing days are null. */
export function closesFromOhlcv(ohlcvList, createdAt, windowDays) {
  const created = Date.parse(createdAt);
  const byDay = new Map();
  for (const row of ohlcvList) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const ts = row[0] * 1000;
    const day = Math.floor((ts - created) / 86400000);
    if (day < 0 || day > windowDays) continue;
    // One candle per day at aggregate=1; keep the latest timestamp seen for the day.
    const prev = byDay.get(day);
    if (prev === undefined || ts > prev.ts) byDay.set(day, { ts, close: row[4] });
  }
  const closes = [];
  for (let d = 0; d <= windowDays; d++) {
    const hit = byDay.get(d);
    closes.push(hit === undefined ? null : Number(hit.close.toPrecision(6)));
  }
  return closes;
}

function poolNameParts(pool) {
  const name = pool?.attributes?.name ?? '';
  const [token] = name.split(' / ');
  return { tokenName: token || 'Unknown token', tokenSymbol: '' };
}

async function freeMode() {
  const out = join(root, 'data', 'live-48h.json');
  const fetchedAt = new Date().toISOString();
  const dexes = await getJson(`${GT}/networks/${NETWORK}/dexes?page=1`);
  await sleep(2000);
  const pools = [];
  let pagesFetched = 0;
  let pageNote = '';
  // The Demo API gates some pages without a key (page 1 works, later pages can 401):
  // a failed page ends the pagination, it does not fail the fetch.
  for (let page = 1; page <= 2; page++) {
    try {
      const payload = await getJson(`${DEMO}/networks/${NETWORK}/new_pools?page=${page}`);
      for (const p of payload.data ?? []) pools.push(p);
      pagesFetched = page;
    } catch (err) {
      pageNote = `new_pools page ${page} refused (${String(err).slice(0, 100)}); kept pages 1..${pagesFetched}.`;
      break;
    }
    await sleep(2000);
  }
  // OHLCV for the best-reserved few, to prove the history path too.
  const byReserve = [...pools].sort((a, b) => Number(b.attributes.reserve_in_usd ?? 0) - Number(a.attributes.reserve_in_usd ?? 0));
  const sample = byReserve.slice(0, config.caps.ohlcv_pools_free_mode);
  const histories = {};
  for (const p of sample) {
    const addr = p.attributes.address;
    try {
      const payload = await getJsonRetry(`${GT}/networks/${NETWORK}/pools/${addr}/ohlcv/day?aggregate=1&limit=2&currency=usd`);
      histories[addr] = (payload?.data?.attributes?.ohlcv_list ?? []).map((r) => [r[0], r[4]]);
    } catch (err) {
      histories[addr] = { error: String(err).slice(0, 120) };
    }
    await sleep(2000);
  }
  const doc = {
    source: 'LIVE',
    kind: 'new-pools-snapshot',
    as_of: fetchedAt.slice(0, 10),
    fetched_at: fetchedAt,
    network: NETWORK,
    coverage: `Pools created in the last 48h (CoinGecko Demo new_pools, ${pagesFetched} page(s) fetched). ${pageNote} OHLCV for the 24 best-reserved pools (GeckoTerminal). NOT a cohort study: the free endpoints expose no creation-date filter, so 7d/30d cohorts need the Analyst key + megafilter.`,
    dex_count: (dexes.data ?? []).length,
    dex_ids: (dexes.data ?? []).map((d) => d.id),
    pools: pools.map((p) => {
      const { tokenName } = poolNameParts(p);
      return {
        pool_address: p.attributes.address,
        token_address: p.relationships?.base_token?.data?.id?.replace(/^solana_/, '') ?? '',
        token_name: tokenName,
        launchpad: p.relationships?.dex?.data?.id ?? 'unknown',
        pool_created_at: p.attributes.pool_created_at,
        fdv_usd: Number(p.attributes.fdv_usd ?? 0),
        reserve_in_usd: Number(p.attributes.reserve_in_usd ?? 0),
        base_price_usd: Number(p.attributes.base_token_price_usd ?? 0),
        ohlcv_day_closes: histories[p.attributes.address] ?? null,
      };
    }),
  };
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  const dexCounts = {};
  for (const p of doc.pools) dexCounts[p.launchpad] = (dexCounts[p.launchpad] ?? 0) + 1;
  process.stdout.write(
    `fetch (free): ${doc.pools.length} pools created in the last 48h, ${doc.dex_count} dexes on Solana -> ${out}\n` +
      `fetch (free): by venue: ${Object.entries(dexCounts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([d, n]) => `${d} ${n}`).join(', ')}\n`,
  );
}

async function analystMode(key) {
  const out = join(root, 'data', 'live-cohorts.json');
  const asOf = new Date().toISOString().slice(0, 10);
  const headers = { 'x-cg-pro-api-key': key };
  const pools = [];
  const cohorts = [
    { cohort: '7d', ageMinH: config.cohorts['7d'].age_min_hours, ageMaxH: config.cohorts['7d'].age_max_hours, window: 7, closes: 8 },
    { cohort: '30d', ageMinH: config.cohorts['30d'].age_min_hours, ageMaxH: config.cohorts['30d'].age_max_hours, window: 30, closes: 31 },
  ];
  for (const c of cohorts) {
    for (const lp of config.launchpads) {
      const cap = config.caps.pools_per_launchpad_per_cohort;
      let page = 1;
      let taken = 0;
      while (taken < cap) {
        const url = megafilterUrl(PRO, { dex: lp.dex, ageMinH: c.ageMinH, ageMaxH: c.ageMaxH, page });
        const payload = await getJson(url, headers);
        const rows = payload.data ?? [];
        if (rows.length === 0) break;
        const included = new Map((payload.included ?? []).map((t) => [t.id, t]));
        for (const p of rows) {
          if (taken >= cap) break;
          const tokenId = p.relationships?.base_token?.data?.id ?? '';
          const token = included.get(tokenId);
          const { tokenName } = poolNameParts(p);
          pools.push({
            _cohort: c.cohort,
            _window: c.window,
            _closes: c.closes,
            pool_address: p.attributes.address,
            token_address: tokenId.replace(/^solana_/, ''),
            token_name: token?.attributes?.name ?? tokenName,
            token_symbol: token?.attributes?.symbol ?? '',
            launchpad: p.relationships?.dex?.data?.id ?? lp.dex,
            pool_created_at: p.attributes.pool_created_at,
            fdv_usd: Number(p.attributes.fdv_usd ?? 0),
            reserve_in_usd: Number(p.attributes.reserve_in_usd ?? 0),
          });
          taken++;
        }
        await sleep(200);
        page++;
        if (page > 10) break;
      }
      process.stdout.write(`fetch (analyst): ${lp.dex} ${c.cohort}: ${taken} pools\n`);
    }
  }
  // OHLCV per pool: daily closes, creation day first.
  for (const p of pools) {
    const url = ohlcvUrl(PRO, p.pool_address, p._closes);
    try {
      const payload = await getJsonRetry(url, headers);
      const list = payload?.data?.attributes?.ohlcv_list ?? [];
      p.closes = closesFromOhlcv(list, p.pool_created_at, p._window);
      const first = p.closes.find((v) => v !== null);
      p.launch_price_usd = first ?? 0;
    } catch (err) {
      p.closes = Array.from({ length: p._closes }, () => null);
      p.launch_price_usd = 0;
      p._ohlcv_error = String(err).slice(0, 120);
    }
    delete p._window;
    delete p._closes;
    await sleep(150);
  }
  const kept = pools.filter((p) => p.launch_price_usd > 0 && p.reserve_in_usd >= config.thresholds.cohort_reserve_min_usd);
  const doc = {
    source: 'LIVE',
    source_detail: `LIVE — CoinGecko onchain API (Analyst key): megafilter cohorts per dex (7d: pools 168–192h old; 30d: 720–744h old; reserve >= $${config.thresholds.cohort_reserve_min_usd}; cap ${config.caps.pools_per_launchpad_per_cohort}/dex/cohort) + daily pool OHLCV. Fetched ${new Date().toISOString()}.`,
    as_of: asOf,
    network: NETWORK,
    pools: kept.map((p) => ({
      pool_address: p.pool_address,
      token_address: p.token_address,
      token_name: p.token_name,
      token_symbol: p.token_symbol,
      launchpad: p.launchpad,
      cohort: p._cohort,
      pool_created_at: p.pool_created_at,
      launch_price_usd: p.launch_price_usd,
      fdv_usd: p.fdv_usd,
      reserve_in_usd: p.reserve_in_usd,
      closes: p.closes,
    })),
  };
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  process.stdout.write(`fetch (analyst): ${kept.length} pools kept of ${pools.length} fetched -> ${out}\n`);
}

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

// CLI entrypoint only: importing this file (e.g. from the test suite) must not fetch.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = arg('mode', 'free');
  if (mode === 'analyst') {
    const key = process.env.COINGECKO_API_KEY;
    if (!key) {
      process.stderr.write('fetch: analyst mode needs COINGECKO_API_KEY in the environment (the hackathon Analyst key, claimed via the access form by 12 Dec). The key is never stored in this repo.\n');
      process.exit(2);
    }
    await analystMode(key);
  } else if (mode === 'free') {
    await freeMode();
  } else {
    process.stderr.write(`fetch: unknown mode "${mode}": use --mode free or --mode analyst\n`);
    process.exit(2);
  }
}
