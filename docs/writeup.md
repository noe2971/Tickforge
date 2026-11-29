# What "filled on touch" gets wrong: a queue-aware replay of two market makers

Tickforge research note. Every number below is copied from [`results/mm_study/trial_4/`](../results/mm_study/trial_4/) (chiefly [`report.md`](../results/mm_study/trial_4/report.md), `runs.csv`, `invented_profit.csv`, `markouts.csv`, `markout_decomposition.csv`), from [`results/mm_study/`](../results/mm_study/) for the original run, or from [`results/benchmarks.md`](../results/benchmarks.md). The rules of the study were written into [`PROGRESS.md`](../PROGRESS.md) (Rules M to Q, and the two fixes in Rules T and U) and committed before each run.

## Summary

A common backtest shortcut treats a limit order as filled whenever the market trades at its price. We replayed one full Nasdaq trading day and compared that **naive** rule with a **queue-aware** rule, in which an order fills only after the real shares ahead of it at its price have traded or been cancelled. Two simple market-making strategies were run on four stocks under both rules and five latencies: 80 runs, all valid, all reported. This is trial 4, the pre-registered study with two strategy bugs fixed; the original run (trial 2) and its bugs are described [below](#the-original-run-trial-2-and-its-two-bugs).

1. **Neither strategy was profitable on this day.** Net P&L was negative in 65 of 80 runs, and in 70 of 80 before the assumed maker rebate.
2. **The naive model overstates fill rates in every case**: its fill rate was higher than the queue-aware one in 40 of 40 pairs of runs. Its P&L was higher in 31 pairs and lower in 9, so it **misstates P&L in both directions**.
3. **Fills are adversely selected, but most of the instant move is mechanical.** The midpoint moved against the fill at horizon zero in all 80 runs; the message that filled us is 40% to 94% of that move on its own (queue-aware, zero latency). After the event the price kept moving against the fill in all 80 runs.
4. **Higher latency raises the fill rate**, in 8 of the 8 queue-aware strategy and stock pairs, **but its effect on profit per filled share is mixed**: lower in 5 of 8.

## Setup

- **Data.** Nasdaq TotalView-ITCH 5.0, 30 January 2019: 368,366,634 messages. Stocks: AAPL, MSFT, INTC, and COLB (chosen by a mechanical rule from the day's message counts, about 2,000 executions, [`itch_01302019_less_liquid_selection.txt`](../results/itch_01302019_less_liquid_selection.txt)).
- **Simulator.** The real book is rebuilt from the feed. Simulated *shadow orders* take a place in the queue at their price (behind every real order already resting, ahead of later ones, ranked by order reference number) and never change the real messages. Orders and market data are both delayed by the latency L, so a reaction reaches the exchange 2L after the event; a real message at the same nanosecond wins. Strategies see only delivered data.
- **Strategies.** *Symmetric*: 100-share post-only quotes one tick inside the spread (or at the best when the spread is under 3 ticks). *Avellaneda-Stoikov*: the 2008 reservation price and spread, with volatility and fill-intensity estimated only from data already seen, rounded to the cent away from the midpoint. Both: inventory limit 500, counted on the position plus every order still open, so it can never be passed; quoting 09:35 to 15:55; P&L marked at the midpoint at 15:55 with no flattening trade.
- **Grid.** 2 strategies x 4 stocks x 2 fill models x latency {0, 10 µs, 100 µs, 1 ms, 10 ms} = 80 runs. Checks on every run: 0 look-ahead violations, 0 `ahead` underflows, and cash and inventory rebuilt from the fills equal the simulator's. Largest |inventory| in any run: 500 shares.

## Results

### 1. Neither strategy made money

At zero latency the queue-aware P&L was negative in 7 of 8 strategy and stock cells (from -$6,641.74 for the symmetric quoter on AAPL to -$60.97 for Avellaneda-Stoikov on INTC) and positive only for Avellaneda-Stoikov on COLB ($88.10). The 1 s midpoint move after a fill averaged between -0.772 and -2.283 cents per share across the queue-aware cells, larger than the half-spread the strategies earned in all 8.

### 2. The naive model overstates fills but misstates P&L in both directions

| Strategy | Stock | Fill rate naive | Fill rate queue-aware | P&L naive ($) | P&L queue-aware ($) | Naive minus queue-aware ($) |
|---|---|---:|---:|---:|---:|---:|
| Symmetric | AAPL | 22.82% | 10.02% | -9,025.90 | -6,641.74 | -2,384.16 |
| Symmetric | MSFT | 32.13% | 17.30% | -1,076.00 | -1,418.87 | 342.87 |
| Symmetric | INTC | 45.00% | 27.86% | 238.00 | -255.74 | 493.74 |
| Symmetric | COLB | 17.82% | 7.66% | -218.10 | -142.22 | -75.88 |
| Avellaneda-Stoikov | AAPL | 5.50% | 3.50% | -1,349.60 | -4,340.48 | 2,990.88 |
| Avellaneda-Stoikov | MSFT | 3.31% | 2.01% | -380.40 | -532.84 | 152.44 |
| Avellaneda-Stoikov | INTC | 2.10% | 1.67% | -22.20 | -60.97 | 38.77 |
| Avellaneda-Stoikov | COLB | 3.37% | 1.26% | 70.20 | 88.10 | -17.90 |

Latency 0. Fill rate is filled shares over shares of accepted orders. Over all 40 pairs (all latencies) the naive model also filled at least as many shares as the queue-aware one every time. Naive minus queue-aware P&L was positive in 31 pairs and negative in 9; at zero latency it was positive in 5 of 8 cells. The sign is not a fixed bias because the naive model inflates two things at once: the profit per share it assumes and the *volume*. For the symmetric quoter on AAPL the profit per share is negative even under the naive model (-$0.00245 on 3,689,300 shares, against -$0.00461 on 1,440,738 queue-aware), so more invented volume made the naive loss larger: -$9,025.90 against -$6,641.74. That reading fits the numbers; the study did not test it separately.

### 3. Adverse selection: the instant move is mostly mechanical, the move after it is not

The midpoint markout compares the midpoint after a fill with the midpoint just before the message that caused it. It was negative at horizon zero in all 80 runs and at 1 s in all 80. Measured against our fill price instead, the 1 s markout was negative in 75 of 80 runs: the price had moved against the fill by more than the half-spread earned.

Horizon zero covers only the nanosecond of the fill, so it is the fill event itself, not other traders reacting. To see how much of it is mechanical, the simulator also records the midpoint right after the filling message alone (PROGRESS.md, Rule S, fixed before it ran). Per fill, the horizon-zero markout H0 splits into T, the filling message's own effect, and R, the rest of the same nanosecond; D is the move from horizon zero to 1 s. Queue-aware, zero latency, cents per share:

| Strategy | Stock | H0 | T (filling message) | T / H0 | D (after, to 1 s) |
|---|---|---:|---:|---:|---:|
| Symmetric | AAPL | -0.477 | -0.368 | 0.77 | -0.675 |
| Symmetric | MSFT | -0.359 | -0.199 | 0.55 | -0.413 |
| Symmetric | INTC | -0.351 | -0.141 | 0.40 | -0.460 |
| Symmetric | COLB | -0.767 | -0.647 | 0.84 | -0.802 |
| Avellaneda-Stoikov | AAPL | -0.540 | -0.451 | 0.84 | -0.589 |
| Avellaneda-Stoikov | MSFT | -0.707 | -0.586 | 0.83 | -0.471 |
| Avellaneda-Stoikov | INTC | -0.503 | -0.361 | 0.72 | -0.475 |
| Avellaneda-Stoikov | COLB | -1.065 | -1.002 | 0.94 | -1.218 |

T is mechanical. After an execution it is non-zero only when that trade took the last shares at the best price on our side. After a real order arrives at our price, the order that in reality would have traded with us still shows in the real feed as the new best price on the other side. For those crossing-add fills T was all of H0, and the midpoint then moved back toward us in 6 of 8 cells, which fits an artifact that fades. D contains no part of the fill event. It was negative in all 80 runs, so the price does keep moving against these fills: that is the adverse selection the data show most cleanly. Pooled over the queue-aware runs, half of the 1 s markout happens at the fill and half after it. Every latency and horizon is in [`markout_decomposition.csv`](../results/mm_study/trial_4/markout_decomposition.csv); the curves are in [`markouts.csv`](../results/mm_study/trial_4/markouts.csv) and [`markout_curves.png`](../results/mm_study/trial_4/markout_curves.png).

### 4. Latency raises fill rates; its effect on profit per filled share is mixed

Queue-aware, zero latency against 10 ms:

| Strategy | Stock | Fill rate, 0 | Fill rate, 10 ms | Filled shares, 0 | Filled shares, 10 ms | P&L per filled share, 0 ($) | P&L per filled share, 10 ms ($) |
|---|---|---:|---:|---:|---:|---:|---:|
| Symmetric | AAPL | 10.02% | 12.99% | 1,440,738 | 1,361,572 | -0.00461 | -0.00891 |
| Symmetric | MSFT | 17.30% | 26.22% | 991,489 | 1,079,788 | -0.00143 | -0.00208 |
| Symmetric | INTC | 27.86% | 41.63% | 421,753 | 434,278 | -0.00061 | -0.00097 |
| Symmetric | COLB | 7.66% | 9.20% | 39,682 | 38,806 | -0.00358 | -0.00149 |
| Avellaneda-Stoikov | AAPL | 3.50% | 5.54% | 580,444 | 743,591 | -0.00748 | -0.00794 |
| Avellaneda-Stoikov | MSFT | 2.01% | 4.07% | 114,697 | 209,458 | -0.00465 | -0.00284 |
| Avellaneda-Stoikov | INTC | 1.67% | 2.39% | 21,624 | 29,100 | -0.00282 | -0.00320 |
| Avellaneda-Stoikov | COLB | 1.26% | 1.80% | 7,074 | 9,898 | 0.01245 | 0.01268 |

The fill rate rose in all 8 cells. Part of that is a smaller denominator: a slower strategy sends fewer orders, and shares quoted fell in 8 of 8. Filled shares rose in 6 of 8. Fills from a real order arriving at our price rose in all 8, and fills from real trades fell in 5. Profit per filled share fell in 5 of 8; the exceptions are the symmetric quoter on COLB and Avellaneda-Stoikov on MSFT and COLB. The details table in the report shows the shift for the symmetric quoter on MSFT. Fills from a real order arriving on the other side at our price rose from 367 to 7,278 (zero latency to 1 ms), and the half-spread captured per share fell from 0.526 to 0.239 cents. This fits a reading in which a slower strategy leaves stale quotes in the book that incoming orders pick off; it is a reading of those counts, not a separate test.

## The original run (trial 2) and its two bugs

Trial 2 was the pre-registered run, and it is kept unchanged in [`results/mm_study/`](../results/mm_study/report.md); rerunning it reproduces its CSVs byte for byte. An audit before publishing found two bugs, both in the strategies. Each fix ran as a new trial with its rules and hypotheses committed first, and every hypothesis written for them held. Making trial 4 the headline was decided after its results were seen, because it is the run that does what the locked rules say; the decision is recorded in `PROGRESS.md`.

- **The inventory limit leaked.** It was checked against the reported position only. When the strategy moved a quote, the old order could still fill before the replacement reached the exchange, and then the replacement could fill in full. At zero latency this happens inside one nanosecond, because real messages win ties. 20 of the 40 queue-aware runs went past 500, up to 590. Trial 3 has this fix alone: queue-aware P&L at zero latency moved by only -$47.92 to +$40.41, and trial 2's headline counts all held except that shares quoted fell in 8 of 8 latency pairs instead of 7.
- **Avellaneda-Stoikov rounded toward the midpoint.** Its rule rounds away from the midpoint; the code rounded to the nearest cent, and its unit test encoded that. On these one-tick stocks the nearest cent was often the best price itself, so trial 2's quotes joined the queue where the rule puts them a tick behind. From trial 2 to trial 4 (trial 3 alone moved it by less than 0.2 points), that strategy's queue-aware fill rate at zero latency fell from 24.36% to 2.01% on MSFT and from 33.77% to 1.67% on INTC, and its losses shrank with its volume (AAPL -$8,755.09 to -$4,340.48). The symmetric quoter does not round.
- **What changed in the findings.** Trial 2 had net P&L negative in 59 of 80 runs (now 65), naive minus queue-aware P&L positive in 33 pairs and negative in 7 (now 31 and 9), and the filling message at 40% to 93% of the horizon-zero markout (now 40% to 94%). The latency finding moved most. From zero to 10 ms, filled shares fell in 5 of 8 pairs in trial 2 and in 2 of 8 now, and profit per filled share fell in 6 of 8 then and 5 now. The pairs that changed are all Avellaneda-Stoikov, and they changed with the rounding fix.

Side-by-side tables are in the [README](../README.md#the-original-run-trial-2-and-its-two-bugs).

## Limitations

- **One day.** Everything is 30 January 2019. There are no significance tests, and one day cannot separate an edge from noise; no claim here goes beyond these runs.
- **Fee assumption.** Fees are an assumption. The taker fee of $0.0030 per share is the Reg NMS cap on access fees. The maker rebate of $0.0020 per share is an assumed middle value: Nasdaq's 2019 rebates depended on a member's volume tier, and the exact base tier was not verified. The strategies only post, so in practice only the rebate matters. Every run reports P&L before fees, so any rebate can be applied by hand.
- **Fees not modelled.** Regulatory fees on sales (SEC Section 31, FINRA TAF) and clearing costs; they could only lower P&L.
- **COLB is decided by end-of-day inventory.** Its 20 runs range from -$218.10 to +$138.25, and 19 of them ended holding 400 to 500 shares marked at the 15:55 midpoint, so a few cents of price move set the sign. COLB results should not be read as an edge.
- **No hidden liquidity.** Non-displayed orders cannot be queued, and hidden trades and crosses never fill a queue-aware order.
- **A real order arriving at our price is assumed to trade with us.** A post-only order would have been rejected or repriced instead, so these fills are an upper bound. They are 2.3% to 48.0% of queue-aware fills and a larger share at 10 ms than at zero latency in all 8 pairs, so the latency result leans on this assumption.
- **Our orders do not affect the market.** A real order behind our filled shadow order still trades exactly as in the feed.
- **Strategies are simple and untuned.** Parameters were fixed before the first run and never changed; the two fixes make the code do what the rules already said.

## Reproduce

`tools/reproduce_mm_study.sh 4` reruns trial 4 from `data/01302019_AAPL_MSFT_INTC_COLB.tfc` and checks every CSV byte for byte against `results/mm_study/trial_4/` (`tools/reproduce_mm_study.sh 2` does the same for the original run). See the [README](../README.md) for the data. The interactive version of these results, with a replay of four minutes of the book, is at <https://noe2971.github.io/tickforge/>.
