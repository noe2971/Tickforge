# What "filled on touch" gets wrong: a queue-aware replay of two market makers

Tickforge research note. Every number below is copied from [`results/mm_study/`](../results/mm_study/) (chiefly [`report.md`](../results/mm_study/report.md), `runs.csv`, `invented_profit.csv`, `markouts.csv`) or from [`results/benchmarks.md`](../results/benchmarks.md). The rules of the study were written into [`PROGRESS.md`](../PROGRESS.md) (Rules M to Q) and committed before the run.

## Summary

A common backtest shortcut treats a limit order as filled whenever the market trades at its price. We replayed one full Nasdaq trading day and compared that **naive** rule with a **queue-aware** rule, in which an order fills only after the real shares ahead of it at its price have traded or been cancelled. Two simple market-making strategies were run on four stocks under both rules and five latencies: 80 runs, all valid, all reported.

1. **Neither strategy was profitable on this day.** Net P&L was negative in 59 of 80 runs, and in 72 of 80 before the assumed maker rebate.
2. **The naive model overstates fill rates in every case**: its fill rate was higher than the queue-aware one in 40 of 40 pairs of runs. Its P&L was higher in 33 pairs and lower in 7, so it **misstates P&L in both directions**.
3. **Fills are adversely selected, but most of the instant move is mechanical.** The midpoint moved against the fill at horizon zero in all 80 runs; the message that filled us is 40% to 93% of that move on its own (queue-aware, zero latency). After the event the price kept moving against the fill in all 80 runs.
4. **Higher latency raises the fill rate, mostly by quoting less, and lowers profit per filled share** in 6 of the 8 queue-aware strategy and stock pairs. Filled shares themselves fell in 5 of 8.

## Corrections: trials 3 and 4

Everything below is trial 2, the pre-registered run, unchanged; rerunning it reproduces its CSVs byte for byte. An audit before publishing found two strategy bugs, and each fix ran as a new trial with its rules committed first ([`PROGRESS.md`](../PROGRESS.md), Rules T and U).
- **Trial 3** sizes orders from the position plus every open order on that side, so inventory never passes 500 (trial 2 reached 590). Every count in this note holds in it, except that shares quoted fell from zero latency to 10 ms in 8 of 8 pairs, not 7.
- **Trial 4** also rounds Avellaneda-Stoikov's quotes away from the midpoint, as its rule says; trial 2 rounded to the nearest cent. This changes that strategy a lot. Its queue-aware fill rate at zero latency falls to between 1.26% and 3.50% (trial 3: 2.24% to 33.58%), and its losses shrink with its volume. The symmetric quoter is unchanged.
- **What holds in trial 4.** Findings 1 to 3 hold: net P&L negative in 65 of 80 runs; naive fill rate higher in 40 of 40 pairs; naive minus queue-aware P&L of both signs (31 and 9). Finding 4 holds only in part: the fill rate rose in 8 of 8 pairs, but filled shares fell in only 2 and profit per filled share in 5.

The full comparison is in the [README](../README.md#corrections-after-an-audit-trials-3-and-4).

## Setup

- **Data.** Nasdaq TotalView-ITCH 5.0, 30 January 2019: 368,366,634 messages. Stocks: AAPL, MSFT, INTC, and COLB (chosen by a mechanical rule from the day's message counts, about 2,000 executions, [`itch_01302019_less_liquid_selection.txt`](../results/itch_01302019_less_liquid_selection.txt)).
- **Simulator.** The real book is rebuilt from the feed. Simulated *shadow orders* take a place in the queue at their price (behind every real order already resting, ahead of later ones, ranked by order reference number) and never change the real messages. Orders and market data are both delayed by the latency L, so a reaction reaches the exchange 2L after the event; a real message at the same nanosecond wins. Strategies see only delivered data.
- **Strategies.** *Symmetric*: 100-share post-only quotes one tick inside the spread (or at the best when the spread is under 3 ticks). *Avellaneda-Stoikov*: the 2008 reservation price and spread, with volatility and fill-intensity estimated only from data already seen. Both: inventory limit 500, quoting 09:35 to 15:55, P&L marked at the midpoint at 15:55 with no flattening trade.
- **Grid.** 2 strategies x 4 stocks x 2 fill models x latency {0, 10 µs, 100 µs, 1 ms, 10 ms} = 80 runs. Checks on every run: 0 look-ahead violations, 0 `ahead` underflows, and cash and inventory rebuilt from the fills equal the simulator's.

## Results

### 1. Neither strategy made money

At zero latency the queue-aware P&L was negative in 7 of 8 strategy and stock cells (from -$8,755.09 for Avellaneda-Stoikov on AAPL to -$135.00 for the symmetric quoter on COLB) and positive only for Avellaneda-Stoikov on COLB ($51.95). The 1 s midpoint move after a fill averaged between -0.559 and -1.841 cents per share across the queue-aware cells, larger than the half-spread the strategies earned.

### 2. The naive model overstates fills but misstates P&L in both directions

| Strategy | Stock | Fill rate naive | Fill rate queue-aware | P&L naive ($) | P&L queue-aware ($) | Naive minus queue-aware ($) |
|---|---|---:|---:|---:|---:|---:|
| Symmetric | AAPL | 22.82% | 10.02% | -9,025.90 | -6,593.82 | -2,432.08 |
| Symmetric | MSFT | 32.13% | 17.32% | -1,076.00 | -1,459.28 | 383.28 |
| Symmetric | INTC | 44.99% | 27.86% | 238.00 | -266.66 | 504.66 |
| Symmetric | COLB | 17.82% | 7.62% | -218.10 | -135.00 | -83.10 |
| Avellaneda-Stoikov | AAPL | 12.67% | 7.32% | -5,614.50 | -8,755.09 | 3,140.59 |
| Avellaneda-Stoikov | MSFT | 33.62% | 24.36% | 345.20 | -1,058.02 | 1,403.22 |
| Avellaneda-Stoikov | INTC | 47.87% | 33.77% | 214.00 | -358.29 | 572.29 |
| Avellaneda-Stoikov | COLB | 6.29% | 2.25% | 5.70 | 51.95 | -46.25 |

Latency 0. Fill rate is filled shares over shares of accepted orders. Over all 40 pairs (all latencies) the naive model also filled at least as many shares as the queue-aware one every time. Naive minus queue-aware P&L was positive in 33 pairs and negative in 7; at zero latency it was positive in 5 of 8 cells. The sign is not a fixed bias because the naive model inflates two things at once: the profit per share it assumes and the *volume*. For the symmetric quoter on AAPL the profit per share is negative even under the naive model (-$0.00245 on 3,689,300 shares, against -$0.00456 on 1,447,104 queue-aware), so more invented volume made the naive loss larger: -$9,025.90 against -$6,593.82. That reading fits the numbers; the study did not test it separately.

### 3. Adverse selection: the instant move is mostly mechanical, the move after it is not

The midpoint markout compares the midpoint after a fill with the midpoint just before the message that caused it. It was negative at horizon zero in all 80 runs and at 1 s in all 80. Measured against our fill price instead, the 1 s markout was negative in 77 of 80 runs: the price had moved against the fill by more than the half-spread earned.

Horizon zero covers only the nanosecond of the fill, so it is the fill event itself, not other traders reacting. To see how much of it is mechanical, the simulator also records the midpoint right after the filling message alone (PROGRESS.md, Rule S, fixed before the run; trial 2 rerun byte for byte). Per fill, the horizon-zero markout H0 splits into T, the filling message's own effect, and R, the rest of the same nanosecond; D is the move from horizon zero to 1 s. Queue-aware, zero latency, cents per share:

| Strategy | Stock | H0 | T (filling message) | T / H0 | D (after, to 1 s) |
|---|---|---:|---:|---:|---:|
| Symmetric | AAPL | -0.477 | -0.368 | 0.77 | -0.673 |
| Symmetric | MSFT | -0.360 | -0.199 | 0.55 | -0.415 |
| Symmetric | INTC | -0.352 | -0.141 | 0.40 | -0.461 |
| Symmetric | COLB | -0.775 | -0.653 | 0.84 | -0.794 |
| Avellaneda-Stoikov | AAPL | -0.506 | -0.424 | 0.84 | -0.492 |
| Avellaneda-Stoikov | MSFT | -0.411 | -0.309 | 0.75 | -0.148 |
| Avellaneda-Stoikov | INTC | -0.376 | -0.220 | 0.58 | -0.298 |
| Avellaneda-Stoikov | COLB | -0.959 | -0.893 | 0.93 | -0.882 |

T is mechanical. After an execution it is non-zero only when that trade took the last shares at the best price on our side. After a real order arrives at our price, the order that in reality would have traded with us still shows in the real feed as the new best price on the other side. For those crossing-add fills T was all of H0, and the midpoint then moved back toward us in 7 of 8 cells, which fits an artifact that fades. D contains no part of the fill event. It was negative in all 80 runs, so the price does keep moving against these fills: that is the adverse selection the data show most cleanly. Pooled over the queue-aware runs, 55% of the 1 s markout happens at the fill and 45% after it. Every latency and horizon is in [`markout_decomposition.csv`](../results/mm_study/markout_decomposition.csv); the curves are in [`markouts.csv`](../results/mm_study/markouts.csv) and [`markout_curves.png`](../results/mm_study/markout_curves.png).

### 4. Latency raises fill rates and lowers profit per filled share

Queue-aware, zero latency against 10 ms:

| Strategy | Stock | Fill rate, 0 | Fill rate, 10 ms | P&L per filled share, 0 ($) | P&L per filled share, 10 ms ($) |
|---|---|---:|---:|---:|---:|
| Symmetric | AAPL | 10.02% | 11.87% | -0.00456 | -0.00901 |
| Symmetric | MSFT | 17.32% | 25.38% | -0.00147 | -0.00206 |
| Symmetric | INTC | 27.86% | 41.23% | -0.00063 | -0.00098 |
| Symmetric | COLB | 7.62% | 8.47% | -0.00339 | -0.00134 |
| Avellaneda-Stoikov | AAPL | 7.32% | 8.57% | -0.00686 | -0.00883 |
| Avellaneda-Stoikov | MSFT | 24.36% | 24.81% | -0.00063 | -0.00171 |
| Avellaneda-Stoikov | INTC | 33.77% | 36.83% | -0.00060 | -0.00125 |
| Avellaneda-Stoikov | COLB | 2.25% | 2.86% | 0.00421 | 0.00641 |

The fill rate rose in all 8 cells and profit per filled share fell in 6; the two exceptions are COLB, whose P&L is set mostly by its end-of-day inventory (see limitations). The higher fill rate is mostly a smaller denominator: filled shares fell in 5 of the 8 cells, while shares quoted fell in 7, because a slower strategy sends fewer orders. Fills from a real order arriving at our price rose in all 8 and fills from real trades fell in 7. The details table in the report shows this for the symmetric quoter on MSFT: fills triggered by a real execution fell as latency grew, while fills from a real order arriving on the other side at our price rose from 357 to 7,252 (zero latency to 1 ms), and the half-spread captured per share fell from 0.527 to 0.239 cents. This fits a reading in which a slower strategy leaves stale quotes in the book that incoming orders pick off; it is a reading of those counts, not a separate test.

## Limitations

- **One day.** Everything is 30 January 2019. There are no significance tests, and one day cannot separate an edge from noise; no claim here goes beyond these runs.
- **Fee assumption.** Fees are an assumption. The taker fee of $0.0030 per share is the Reg NMS cap on access fees. The maker rebate of $0.0020 per share is an assumed middle value: Nasdaq's 2019 rebates depended on a member's volume tier, and the exact base tier was not verified. The strategies only post, so in practice only the rebate matters. Every run reports P&L before fees, so any rebate can be applied by hand.
- **COLB is decided by end-of-day inventory.** Its 20 runs range from -$218.10 to +$129.80, and every COLB run ended with 300 to 500 shares marked at the 15:55 midpoint, so a few cents of price move set the sign. COLB results should not be read as an edge.
- **The inventory limit leaked in trial 2.** The 500-share limit was checked against the position reported to the strategy, so fills in flight could pass it: 20 of the 40 queue-aware runs went past 500, up to 590 (naive: none), including at zero latency, where a fill and the replacement order sized from the old position reach the exchange at the same nanosecond. Trial 3 fixes it.
- **No hidden liquidity.** Non-displayed orders cannot be queued, and hidden trades and crosses never fill a queue-aware order.
- **A real order arriving at our price is assumed to trade with us.** A post-only order would have been rejected or repriced instead, so these fills are an upper bound. They are 2.3% to 48.8% of queue-aware fills and a larger share at 10 ms than at zero latency in all 8 pairs, so the latency result leans on this assumption.
- **Fees.** Regulatory fees on sales (SEC Section 31, FINRA TAF) and clearing costs are not modelled; they could only lower P&L.
- **Our orders do not affect the market.** A real order behind our filled shadow order still trades exactly as in the feed.
- **Strategies are simple and untuned.** Parameters were fixed before the run and not changed after it.

## Reproduce

`tools/run_mm_study.sh 2` regenerates `results/mm_study/` from `data/01302019_AAPL_MSFT_INTC_COLB.tfc` (see the [README](../README.md) for the data). The interactive version of these results, with a replay of four minutes of the book, is at <https://noe2971.github.io/tickforge/>.
