# Launch Radar: Long Tail Survival Edition

Entry for the **CoinGecko Long Tail hackathon** (CoinGecko API × Superteam), **Analytics, Data & Media** track. Submissions close **15 December 2026, 23:59 UTC**; results 22 December.

**Launch Radar** ranked pre-token protocols by implied value. This edition — the **new feature, built during the hackathon window 1–15 December 2026** — asks the other end of the funnel: of the tokens that actually launch on Solana, **how many survive, and what are the survivors worth?**

- **Survival study per launchpad.** One cohort per launch venue (Pump.fun, PumpSwap, Raydium LaunchLab, Boop.fun, Meteora DBC, Heaven, Wavebreak, Token Mill): every pool created inside a 24-hour window, tracked by daily closes. Share alive at 7 and 30 days, share still above launch price, rug rate, median time-to-rug, median peak multiple, and a Kaplan-Meier survival curve.
- **Survivors board.** The 30-day pools still alive, priced by the same peer-multiple implied-value model as Launch Radar — pool reserve in place of TVL, FDV in place of market cap, launchpad in place of category — with a detail view showing the model's arithmetic and each survivor's survival facts.
- **Static dashboard, no network.** The page reads `data.js` baked in at build time, so it works opened locally with no requests at all.

## What is new here (hackathon rule)

Launch Radar (the make.fun token-radar-01 entry) is the base: its peer-multiple model (`lib/model.ts`) and its static-dashboard pattern are reused. **Everything about survival is new and was built 7 December 2026, inside the hackathon window:**

- `lib/survival.ts` — cohort definitions, alive/rug rules, Kaplan-Meier curves, time-to-rug, peak/drawdown, the survivors board.
- `lib/sample.ts` + `tools/sample-data.mjs` — the deterministic sample generator.
- `tools/fetch.mjs` — the CoinGecko onchain data layer (free snapshot + Analyst megafilter cohorts).
- `dashboard/` — launchpad table, survival-curve chart, survivors board, methodology panel.
- `test/survival.test.js` — the survival test suite.

## How CoinGecko API is used

Every number comes from CoinGecko's onchain API (network `solana`):

| Endpoint | Used for | Needs a key? |
|---|---|---|
| `GET /onchain/pools/megafilter?networks=solana&dexes=<dex>&pool_age_min=<h>&pool_age_max=<h>&sort=pool_created_at_desc` | True 7d/30d cohorts per launch venue | Yes — Analyst plan and above (Pro API base) |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/day?aggregate=1&limit=31&currency=usd` | One daily close per day of each pool's window | Yes — Analyst plan (Pro API base) |
| `GET /onchain/networks/solana/new_pools` | Newest pools, past 48h (free-mode snapshot only) | No — free Demo API |
| `GET /onchain/networks/solana/dexes` (GeckoTerminal, keyless) | Venue ids and labels | No |

The **Analyst API key is not in this repo and not in the code**. It comes from the environment (`COINGECKO_API_KEY`) and is claimed through the hackathon's Analyst access form (deadline 12 Dec 2026, 23:59 UTC). The free Demo endpoints were verified live on 7 Dec 2026: `new_pools` works without a key; top-pools and the CoinGecko dex list return 401 without one, so free mode uses GeckoTerminal for those.

## How it uses Solana

Every pool and token in the study is on Solana: all eight launch venues are Solana launchpads, and every price, reserve and FDV is read from Solana DEX pools through CoinGecko's onchain API with network id `solana`. The dashboard names the network on every view.

## The model

Survival first, then value. A pool is **alive** while its price holds at least **5% of its launch price**; the final day-7 / day-30 check additionally needs **$1,000+ of reserve** left. A **rug** is a price falling below 5% of launch inside the window; **time-to-rug** is the first such day. The survival curve is the Kaplan-Meier share alive at days 1, 3, 7, 14 and 30 — death absorbs, so a pool that rugs stays dead in the curve even if its price later bounces back.

Survivors are priced by the Launch Radar peer-multiple model, re-pointed:

```
implied = round( reserve_usd × peerMultiple(launchpad)
                 × (1 + clamp(change_30d, -50, 100) / 100 × 0.5)
                 × (0.75 + min(age_days, 1460) / 1460 × 0.25) )
```

`peerMultiple(launchpad)` is the median FDV/reserve of the surviving tokens on that launchpad, shrunk toward the global median (prior weight 5) when the launchpad has few survivors, clamped to [0.02, 30.00]. The cap is widened from Launch Radar's 3.00 because token FDV/reserve centres near 5x while protocol mcap/TVL centres near 0.2x — the old cap would bind on every launchpad and the multiples could not differ. The dashboard names the peers behind every multiple, and the page recomputes every row — the test suite checks the page's arithmetic against the board for all survivors.

## Run it

Node 22 or later, standard library only. No dependencies to install (Playwright is only needed for screenshots, resolved from the shared `~/workspace/makefun/node_modules`).

```sh
# Sample data (this build — synthetic, labelled SAMPLE everywhere)
node tools/sample-data.mjs
node main.ts --input data/sample.json --output out

# Free live snapshot (no key; newest pools, past 48h — NOT a cohort study)
node tools/fetch.mjs --mode free

# Full live cohorts (needs the hackathon Analyst key)
COINGECKO_API_KEY=<key> node tools/fetch.mjs --mode analyst
node main.ts --input data/live-cohorts.json --output out

# Tests and screenshots
node --test test/survival.test.js
node tools/shots.mjs
```

Open `out/dashboard/index.html` — no server needed, no network requests.

## Honest data note

**This build renders SAMPLE data**: synthetic pools from a seeded generator (`lib/sample.ts`, seed 20261207), invented to exercise every metric — rugs, slow bleeds, survivors, mooners. The generator's per-launchpad profiles are design choices, not measurements. The dataset is labelled **SAMPLE** on every view, in `data.js`, and in `board.json`, and must not be read as market data. Run `tools/fetch.mjs --mode analyst` with the Analyst key for the live study; the label then flips to **LIVE** with the fetch time and coverage.

## Submission status

This repo is public: [`iamberro/launch-radar-longtail`](https://github.com/iamberro/launch-radar-longtail). A demo video (under 3 minutes, showing the live-data dashboard) has been recorded, and the Superteam Earn submission is in progress ahead of the 15 Dec 2026, 23:59 UTC deadline. Copy `.env.example` to `.env` and fill in your own `COINGECKO_API_KEY` to run the Analyst-mode fetch; no key is committed to this repo.
