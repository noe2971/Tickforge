# Tickforge

[![CI](https://github.com/noe2971/Tickforge/actions/workflows/ci.yml/badge.svg)](https://github.com/noe2971/Tickforge/actions/workflows/ci.yml)

**A C++20 order book and market-making simulator that replays real Nasdaq data and shows what "filled on touch" backtests get wrong.**

**[Open the interactive replay](https://noe2971.github.io/Tickforge/)**: four minutes of real order flow, with a simulated order's live place in the queue.

[![Replay viewer: a 100-share order inside the queue at its price](docs/img/viewer.png)](https://noe2971.github.io/Tickforge/)

## The problem

A common shortcut in backtests: if the market trades at your limit price, your order was filled. In a real exchange your order joins a queue. Every share that was resting at your price before you must trade or cancel before the exchange reaches yours. The shortcut ignores that line, so it reports fills that would never have happened.

How wrong is it? Tickforge measures this against a full day of real exchange data (Nasdaq TotalView-ITCH 5.0, 30 January 2019, 368,366,634 messages). It rebuilds the exact order book, tracks where a simulated order would stand in the queue, and runs the same strategies under both fill rules. Everything is measured; nothing is estimated.

## Method

```mermaid
flowchart TD
    A["Nasdaq ITCH 5.0 feed<br/>368 million messages, one day"] --> B["Streaming parser<br/>gzip, framing, decode"]
    B --> C["FastBook<br/>rebuilds the real order book"]
    C --> D["Shadow orders<br/>queue place set by order reference number"]
    S["Strategy<br/>sees only data already delivered to it"] -->|"orders, delayed by latency"| D
    D --> E{"Fill model"}
    E -->|"queue-aware: the shares ahead of us have traded"| F["Fill"]
    E -->|"naive: anyone trades at our price"| F
    F -->|"report, delayed by latency"| S
    F --> G["Fees, P&L and markouts"]
```

- **Order book.** `FastBook` (memory pools, intrusive queues, sorted level arrays) and `ReferenceBook` (`std::map` and `std::list`, written to be obviously correct) share one interface. A differential fuzz test and a full-day lockstep replay demand identical answers from both ([design](docs/order_book_design.md)).
- **Queue place.** Nasdaq ranks orders at a price by entry time, which the order reference number records. A shadow order takes the largest reference number published so far, so it stands behind every order already there. All 8,096,995 executions of the day hit the order with the smallest reference number at their price ([investigation](results/queue_jumps_01302019.md)).
- **No look-ahead.** Orders reach the exchange after a configurable latency, and a real message stamped at the same nanosecond wins. The strategy only sees its own copy of the book, built from delivered messages. Tests change the future of the data and require identical decisions up to that point ([design](docs/simulator_design.md)).
- **Rules before results.** Every experiment's rules are written into [`PROGRESS.md`](PROGRESS.md) and committed before it runs.

## Benchmarks

Apple M5 Pro (15 logical cores), 24 GiB, macOS 26.6.2, Apple clang 21 with `-O3`, on mains power with Low Power Mode off, recorded at the start and end of each run. Full day, 3 measured passes after a warm-up, median shown. Raw numbers and every pass: [`results/benchmarks.md`](results/benchmarks.md).

| Measurement | Result |
|---|---|
| ITCH parse, whole 4.76 GB gzip file (zlib inflate + frame + decode) | 11.90 s, 30.95 M messages/s, 944.7 MB/s uncompressed |
| Frame + decode alone (zlib excluded) | 199.2 M messages/s |
| Book replay, `FastBook` (frame + decode + book update) | 24.29 s, 14.9 M book messages/s, **66.9 ns per book message**, **0 heap allocations** |
| Book replay, `ReferenceBook` (same) | 91.61 s, 4.0 M book messages/s, 252.3 ns per book message, 442,865,912 heap allocations |
| **Speedup, `FastBook` over `ReferenceBook`** | **3.77x** (identical books at all 11 checkpoints) |

Per-call latency, nanoseconds. The clock (`mach_absolute_time`) ticks every 41.667 ns, so every percentile is a whole number of ticks, accurate to one tick: a p50 of one tick (41.7) or less (<41.7) only says the call is fast. The mean, from the same runs, is the better central number. The timer's own cost (3.85 ns mean) is included.

| Call | `FastBook` p50 / p99 / p99.9 / mean | `ReferenceBook` p50 / p99 / p99.9 / mean |
|---|---:|---:|
| add | 41.7 / 250.0 / 416.7 / 53.3 | 166.7 / 750.0 / 1,041.7 / 232.2 |
| execute | 41.7 / 416.7 / 541.7 / 62.1 | 166.7 / 958.3 / 1,291.7 / 232.6 |
| cancel | <41.7 / 250.0 / 416.7 / 29.3 | 41.7 / 458.3 / 583.3 / 67.4 |
| delete | 41.7 / 416.7 / 625.0 / 65.2 | 166.7 / 958.3 / 1,250.0 / 239.1 |
| replace | 83.3 / 625.0 / 833.3 / 130.2 | 333.3 / 1,125.0 / 1,458.3 / 396.4 |

Correctness checks behind those numbers: 110,000,000 fuzz events with 0 mismatches between the engines (and 11,000,000 more under AddressSanitizer and UBSan); 363,118,215 real book messages replayed with 0 exceptions; 189 tests passing in release and sanitizer builds.

## Headline results

Two market-making strategies (a symmetric quoter one tick inside the spread, and Avellaneda-Stoikov) on AAPL, MSFT, INTC and COLB, 30 January 2019, quoting 09:35 to 15:55, under both fill models and five latencies from 0 to 10 ms. That is 80 runs, all valid, all reported ([full report](results/mm_study/trial_4/report.md)). These are **trial 4**: the pre-registered study with two strategy bugs fixed, so it runs exactly as its locked rules say. The original run, trial 2, and its bugs are [below](#the-original-run-trial-2-and-its-two-bugs).

- **Neither strategy was profitable that day.** Net P&L was negative in 65 of 80 runs, and in 70 of 80 before the assumed maker rebate. At zero latency the queue-aware P&L was negative in 7 of 8 strategy and stock cells.
- **The naive model overstates fill rates in every case**: higher than queue-aware in 40 of 40 pairs of runs.
- **It misstates P&L in both directions.** Naive minus queue-aware P&L was positive in 31 pairs and negative in 9. For the symmetric quoter on AAPL, which loses money per share even under the naive model, the extra volume the naive model invents makes its loss larger (−$9,025.90 against −$6,641.74). For Avellaneda-Stoikov on AAPL it flatters instead (−$1,349.60 against −$4,340.48).
- **Fills are adversely selected, but most of the instant move is mechanical.** The midpoint markout is negative at horizon zero and at one second in all 80 runs. Horizon zero spans one nanosecond, so it measures the fill event itself, not anyone reacting to it. On its own, the message that filled us is 40% to 94% of it in the queue-aware runs at zero latency (77% pooled): the trade also took the last shares at our price, or the order that would have traded with us still shows as the new best price in the real feed. The move *after* the event has no such mechanical part, and it is against the fill in all 80 runs (−0.41 to −1.22 cents per share by one second, queue-aware, zero latency). That is the adverse selection proper ([split](results/mm_study/trial_4/markout_decomposition.csv), method in [`PROGRESS.md`](PROGRESS.md), Rule S).
- **Higher latency raises the fill rate; what it does to profit per share is mixed.** From zero latency to 10 ms the queue-aware fill rate rose in all 8 strategy and stock pairs. Shares quoted fell in 8 of 8 (a slower strategy sends fewer orders) and filled shares rose in 6 of 8. Fills from a real order arriving at our stale price rose in 8 of 8 and fills from real trades fell in 5 of 8. Profit per filled share fell in 5 of 8; the exceptions are symmetric COLB, Avellaneda-Stoikov MSFT and Avellaneda-Stoikov COLB.

At zero latency, which no real system has; it bounds the queue effect, and every latency is in the [report](results/mm_study/trial_4/report.md) (P&L in dollars at 15:55; fill rate = filled shares over shares quoted):

| Strategy | Stock | P&L naive | P&L queue-aware | Fill rate naive | Fill rate queue-aware |
|---|---|---:|---:|---:|---:|
| Symmetric | AAPL | -9,025.90 | -6,641.74 | 22.82% | 10.02% |
| Symmetric | MSFT | -1,076.00 | -1,418.87 | 32.13% | 17.30% |
| Symmetric | INTC | 238.00 | -255.74 | 45.00% | 27.86% |
| Symmetric | COLB | -218.10 | -142.22 | 17.82% | 7.66% |
| Avellaneda-Stoikov | AAPL | -1,349.60 | -4,340.48 | 5.50% | 3.50% |
| Avellaneda-Stoikov | MSFT | -380.40 | -532.84 | 3.31% | 2.01% |
| Avellaneda-Stoikov | INTC | -22.20 | -60.97 | 2.10% | 1.67% |
| Avellaneda-Stoikov | COLB | 70.20 | 88.10 | 3.37% | 1.26% |

Charts, per-latency tables and markout curves: the [interactive results](https://noe2971.github.io/Tickforge/#results) and the [two-page write-up](docs/writeup.md).

## The original run (trial 2) and its two bugs

Trial 2 was the pre-registered run: its rules were committed to [`PROGRESS.md`](PROGRESS.md) before it ran. It is kept unchanged ([report](results/mm_study/report.md)), and rerunning it today reproduces its CSVs byte for byte. An audit before publishing found two bugs, both in the strategies, none in the order book or the simulator. Each fix ran as a new trial, with its rules and hypotheses committed before it ran (Rules T and U), and every hypothesis written for them held. Trial 4 has both fixes. Making it the headline was decided after its results were seen, because it is the run that does what the locked rules say; that decision is recorded in `PROGRESS.md`.

1. **The inventory limit leaked.** The 500-share limit was checked against the position reported to the strategy. When the strategy moved a quote, the old order could still fill before the replacement reached the exchange, and then the replacement could fill in full. At zero latency this happens inside one nanosecond, because real messages win ties. 20 of the 40 queue-aware runs went past 500, up to 590. The fix sizes each order from the position plus every order still open on that side, including one being replaced. [Trial 3](results/mm_study/trial_3/report.md) has this fix alone: largest |inventory| 500 in all 80 runs, and queue-aware P&L at zero latency moved by only −$47.92 to +$40.41.
2. **Avellaneda-Stoikov rounded toward the midpoint.** Its locked rule rounds quotes away from the midpoint (bid down, ask up). The code rounded to the nearest cent, and its unit test encoded that, so half the time a quote moved toward the midpoint. On these one-tick stocks the nearest cent was often the best price itself, so trial 2's quotes joined the queue where the rule puts them a tick behind. The symmetric quoter does not round.

Zero latency, queue-aware, trial 2 → trial 4:

| Strategy | Stock | P&L ($) | Fill rate |
|---|---|---:|---:|
| Symmetric | AAPL | −6,593.82 → −6,641.74 | 10.02% → 10.02% |
| Symmetric | MSFT | −1,459.28 → −1,418.87 | 17.32% → 17.30% |
| Symmetric | INTC | −266.66 → −255.74 | 27.86% → 27.86% |
| Symmetric | COLB | −135.00 → −142.22 | 7.62% → 7.66% |
| Avellaneda-Stoikov | AAPL | −8,755.09 → −4,340.48 | 7.32% → 3.50% |
| Avellaneda-Stoikov | MSFT | −1,058.02 → −532.84 | 24.36% → 2.01% |
| Avellaneda-Stoikov | INTC | −358.29 → −60.97 | 33.77% → 1.67% |
| Avellaneda-Stoikov | COLB | 51.95 → 88.10 | 2.25% → 1.26% |

The headline findings, trial 2 → trial 4:

| Finding | Trial 2 | Trial 4 |
|---|---:|---:|
| Net P&L negative (before the rebate) | 59 of 80 (72) | 65 of 80 (70) |
| Naive fill rate above queue-aware | 40 of 40 | 40 of 40 |
| Naive minus queue-aware P&L positive / negative | 33 / 7 | 31 / 9 |
| Midpoint markout negative at horizon 0, at 1 s, and after the event | 80, 80, 80 | 80, 80, 80 |
| Filling message's share of the horizon-0 markout (queue-aware, zero latency) | 40% to 93% | 40% to 94% |
| Zero to 10 ms: fill rate up / filled shares down / profit per filled share down | 8 / 5 / 6 of 8 | 8 / 2 / 5 of 8 |
| Largest \|inventory\| | 590 | 500 |

The latency finding moved the most. In trial 2, filled shares fell from zero to 10 ms in 5 of 8 pairs, so the higher fill rate looked like quoting less rather than filling more. In trial 4 they fell in only 2. The three pairs that changed are all Avellaneda-Stoikov, and they changed between trials 3 and 4, so that part of trial 2's reading came from the rounding bug.

## Limitations

- **One day of data, four stocks.** There are no significance tests, and nothing here separates an edge from noise. One trading day cannot.
- **No hidden liquidity.** Nasdaq's non-displayed orders cannot be placed in the queue. Hidden trades (`P`) and crosses (`Q`) never fill a queue-aware order.
- **A real order arriving at our price is assumed to trade with us.** If a real order is added on the other side at or through our resting price (with nothing ahead of us), we fill. A post-only order would have been rejected or repriced instead, so these fills are an upper bound. They are 2.3% to 48.0% of queue-aware fills, a larger share at 10 ms than at zero latency in all 8 strategy and stock pairs, so the latency result above leans on this assumption.
- **Simplified fees.** Taker fee $0.0030 per share (the Reg NMS cap), maker rebate $0.0020 per share (an assumed middle value; the exact 2019 tier was not verified). The strategies only post, so in practice only the rebate applies. Every run also reports P&L before fees. Regulatory fees on sales (SEC Section 31, FINRA TAF) and clearing costs are not modelled; they could only lower P&L.
- **Our orders do not affect the market.** A real order behind our filled shadow order still trades exactly as in the feed.
- **COLB's P&L is decided by end-of-day inventory.** Its 20 runs range from −$218.10 to +$138.25, and 19 of them ended holding 400 to 500 shares marked at the 15:55 midpoint, so a few cents of price move set the sign.
- **The replay in the viewer is one four-minute window.** It was picked by a fixed rule (the busiest four minutes by message count) before any simulation ran. It illustrates the mechanics and is not evidence of an edge.

## Build and run

Requires CMake 3.21+, a C++20 compiler and zlib. Google Test and Google Benchmark are fetched by CMake. Python tooling uses [uv](https://github.com/astral-sh/uv).

```bash
cmake --preset release
cmake --build --preset release
ctest --preset release
```

Other presets: `debug` and `debug-sanitize` (AddressSanitizer and UndefinedBehaviorSanitizer). `scripts/check.sh` rebuilds from clean and runs everything the commit gate runs (C++ tests in release and sanitizer builds, the viewer's Node tests and data tests).

Get the data (4.76 GB, resumable download) and build the per-stock file:

```bash
tools/build_data_layer.sh
```

Then:

```bash
build/release/tools/itch_validate data/01302019.NASDAQ_ITCH50.gz           # replay validation of the whole day
build/release/tools/itch_top_levels data/01302019.NASDAQ_ITCH50.gz AAPL 10:00:00 --levels 10
tools/run_book_benchmarks.sh data/01302019.NASDAQ_ITCH50.gz results/itch_01302019_book_peaks.csv   # needs mains power
tools/run_mm_study.sh 5                                                    # a new trial (define it in PROGRESS.md and tools/mm_study.cpp first); needs mains power
tools/reproduce_mm_study.sh 4                                              # rerun trial 4 and check it byte for byte against results/
```

Regenerate and view the replay page:

```bash
build/release/tools/export_replay data/01302019_AAPL_MSFT_INTC_COLB.tfc COLB docs/data/replay_colb.js
python3 tools/export_viewer_data.py
python3 -m http.server 8000 --directory docs
```

Then open `http://localhost:8000`. The page is plain HTML, CSS and JavaScript with no build step; GitHub Pages serves the `docs/` folder.

Strategies can be written in Python through pybind11 bindings (`python/`). Layout: `include/tickforge/` public headers, `src/` implementation, `tests/` GoogleTest and Node tests, `bench/` benchmarks, `tools/` command-line programs, `results/` measured results (files over 5 MB stay out), `docs/` the viewer and design notes. Project rules are in [`CLAUDE.md`](CLAUDE.md) and the session log in [`PROGRESS.md`](PROGRESS.md).

```bash
./scripts/install-hooks.sh   # optional: commit-message hook that strips attribution lines
```

## What is next

- **More days.** The same grid on many trading days, the one change that can tell an edge from noise.
- **Flattened P&L.** Close the end-of-day inventory by crossing the spread and paying the taker fee, so stocks like COLB are not decided by the closing mark.
- **Profile `FastBook`.** The 66.9 ns per message is measured; where it goes (cache misses on the id map and levels are the obvious guess) is not yet.
