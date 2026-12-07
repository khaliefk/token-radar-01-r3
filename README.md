[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/khaliefk/token-radar-01-r3/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/khaliefk/token-radar-01-r3/reward.svg)](https://make.fun/bounty/token-radar-01)

# Token Radar — pre-token protocols ranked by implied launch value

A token launch radar. It reads a sealed snapshot of DefiLlama's protocol index
(758 protocols, fetched 2026-11-14), accounts for every protocol in it, and ranks
the pre-token ones by what a token launch would be worth if their record stayed
as it is. Each ranked protocol carries a point value, a low–high band and an
eight-step farm plan with costs and times.

## The accounting

Every protocol lands in exactly one set:

- **198 ranked**: 40 watchlist protocols (the house list, at or above the $50M
  floor with no token on record), 138 early protocols below the floor that pass
  the same visible tests, and 20 adjacent protocols at or above the floor that
  pass every visible test and sit off the house list only on DefiLlama's
  parent-protocol record, which the snapshot does not carry. Adjacent rows are
  flagged wherever they appear. No ranked row fails a watchlist test.
- **416 live**: protocols that record a token, shown at market values and never
  ranked. 128 of them carry a market cap and a category; those priced protocols
  are what the model fits and backtests on.
- **144 set aside**: protocols that record no token but are wrapped, staked,
  bridged, versioned or exchange products of tokens that already trade, each
  listed with the watchlist rule's reason. Ranking them as launches would
  double-count those tokens.

## The model (radar-4)

Radar-3 priced every protocol at TVL times a category multiple, so a protocol
ten times larger came out ten times more valuable. The snapshot's priced
protocols say otherwise: log market-cap-to-TVL falls as log TVL rises
(grouped-median slope −0.6528, least-squares slope −0.4777 over the 128 priced
protocols). Radar-4 prices that in.

```
lt        = ln(tvl);  ltRef = median lt over the priced set
intercept = median( ln(mcap/tvl) - (alpha-1)*(lt - ltRef) )
offset(c) = clamp( median residual(c) * n/(n+3), -0.30, +0.30 )
multiple  = exp( intercept + (alpha-1)*(lt - ltRef) + offset )
growth    = 1 + clamp(change_7d, -60, 120)/100 * 0.20
maturity  = ( ln(age+30) / ln(395) )^0.30
implied   = round( tvl * multiple * growth * maturity )
band      = implied * exp( residual p9..p91, category-blended by n/(n+5) )
```

- **Scale exponent.** α = 0.60: value grows with TVL, but at a diminishing
  multiple. The reference TVL is the priced set's median ($32.6M), where the
  multiple is 0.2476×.
- **Robust centre and offsets.** The intercept and each category offset are
  medians, so the priced set's extreme ratios (one protocol trades at 400× its
  TVL, another at 0.0003×) cannot drag a category. Offsets shrink by n/(n+3)
  and cap at ±0.30 in log space; a category with no priced protocol gets
  offset 0 and the global band.
- **Growth and age.** The seven-day TVL change enters dampened (weight 0.20,
  clamped); an unreported change counts flat and is flagged. Age enters as a
  log curve anchored at 365 days; an unknown age counts as 365 and is flagged.
- **Band.** The priced set's own residuals under this formula: 9th and 91st
  percentiles, with a category's own residual percentiles blended in by
  n/(n+5).

`lib/model.ts` backtests radar-4 against radar-3 leave-one-out on the 128
priced protocols through one shared harness, and the dashboard recomputes both
backtests in the page from the shipped priced set and checks them against the
board's numbers:

| Metric (n=128) | radar-4 | radar-3 |
| --- | ---: | ---: |
| Spearman rank correlation | 0.4424 | 0.3989 |
| Kendall tau | 0.3135 | 0.2835 |
| Median absolute % error | 0.8500 | 0.9021 |
| Mean \|log error\| | 1.5572 | 1.7863 |
| Band coverage | 0.7578 | 0.7344 |
| Band median width | 67.77× | 78.84× |

The dashboard also carries a model sandbox: move α, the offset shrinkage or
cap, the growth weight or the maturity exponent and the page refits the model,
re-ranks the board and recomputes the leave-one-out Spearman. No protocol name
is special-cased: one classification and one scoring function handle every
row, and each detail view recomputes its value in the page and says whether it
agrees with the board. Implied value is a model, not a promise: it says what a
token would be worth if the protocol's record stayed as it is, never whether
or when a token is issued, and a protocol that records no token may still have
one its record does not carry.

## Farm plans

Each ranked row carries eight steps derived from the protocol's own record
(category, chains, TVL, seven-day move, age): a wallet and gas setup priced by
its first chain's cost tier, a main action with capital from its TVL tier
(staged when its TVL fell more than 15% in the week), a second-chain or
second-position step, a weekly action, a hold duration, a weekly risk check
against the snapshot TVL, a claim-safety check, and a log-and-unwind step.
Each step states what it costs and how long it takes, and the plan's estimated
all-in outlay is summed from its own figures.

## Run it

Node 22, standard library only, no network, nothing to install:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
```

That writes `out/board.json` (198 rows), `out/data.js` (the dashboard's data),
`out/dashboard/` (the static page: `index.html`, `app.css`, `app.js`),
`out/screenshots/` (board, detail, filtered), and `out/dossier.json` (the
judge's dossier, built by `vendor/makefun-board.ts`).

## Layout

- `main.ts` — the entry point: reads the snapshot, writes the outputs, checks
  the accounting closes and the board passes the gate's rules.
- `lib/model.ts` — classification, the radar-4 fit, scoring, the band, the
  leave-one-out backtest against radar-3, the board builder, farm plans.
- `dashboard/` — the static page, no network: tiered sortable/filterable board
  with log-scaled value bands, live and set-aside sets, per-protocol detail
  drawer with the value build-up and farm totals, TVL-versus-value scatter,
  category offsets, backtest table and model sandbox.
- `vendor/makefun-board.ts` — make.fun's dossier library (vendored).
- `screenshots/` — the three screenshots of the dashboard, 1440×900.

## License

MIT. See `LICENSE`.
