# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/Xiobaisme/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/Xiobaisme/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

TideSwing — a trend-gated dip-swing trader for Coinbase Wrapped BTC (CBBTC) against USDC, entered in the [btc-race-24h-20261201-1800](https://make.fun/bounty/btc-race-24h-20261201-1800) bounty on make.fun.

## Run it

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>

## How it works

- **Entry (dip + tide gate):** when flat, the close is 25 bps or more below the mean of the last 30 closes, **and** the close sits at or above the mean of the last 240 closes, buy $100 tranches — up to 2 a bar, 10 in a swing ($1,000). The tide gate is the whole point: in a slide the 240-bar mean hangs above the price for hours, so the bot waits in cash instead of averaging down into a falling knife.
- **Ladder:** the first buy arms the swing; while it is open, every further bar that closes at or below the first buy's close adds up to 2 more tranches, so the average buy price walks down with the dip instead of chasing a rising price.
- **Exit:** when the close reaches 95 bps above the quantity-weighted average buy price, sell the whole position at once. The exit is latched, so a pullback mid-exit never strands tranches.
- **Re-entry guard:** after a take-profit exit, no new dip-buy until the price recovers above the exit trigger, or 120 bars have passed.
- **No stop-loss:** every stop in the 80–300 bps range was tested across five real 24h windows, their time-reversals and block-shuffled copies; stops lost money to whipsaw on the real windows and their benefit on reversed windows did not survive fresh shuffles. The tide gate and the $1,000 position cap bound the risk instead.

## Why this shape

The two predecessor bots taught the two failure modes. DipSlam (4h race, dev +$19.41) bought every dip including the ones on the way down, and its 20 bps dip / 50 bps take-profit left money on the table in wide swings. StepGrid (24h race, dev +$5.83) bought a fixed grid and ended holding lots it could never sell. TideSwing keeps DipSlam's ladder-and-latched-exit shape and adds the filter both lacked. Measured on the same windows: the ungated core averages −$24.59 on time-reversed (down-trending) windows; with the tide gate, −$0.51. The 95 bps take-profit is the pooled winner over 80/90/100 bps on a 90-window suite (means +$6.52 / +$7.10 / +$7.67 / +$7.63).

## Backtest (faithful integer replay of the harness fill model)

| window | net PnL | trades | maxDD |
|---|---|---|---|
| dev (1,440 bars) | +$13.02 | 41 | 1.90% |
| 5 real 24h windows (22–30 Nov) | +$11.15 to +$22.85, all positive | 14–31 | ≤1.95% |
| 5 time-reversed windows | mean −$0.51 | — | — |
| 90-window pooled suite (real + reversed + shuffled) | mean +$7.67, median +$8.92 | — | — |

On the same new dev window, the predecessors score: DipSlam +$11.03 (132 trades, maxDD 1.40%), StepGrid +$2.53 (24 trades, maxDD 0.17%), buy-and-hold +$25.25 (1 trade, maxDD 1.94%).

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, BigInt math only: no clock, no randomness, no network).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit SDK shim.
- `LICENSE` — MIT.
