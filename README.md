# Tickforge

**A C++20 order book and market-making simulator that replays real Nasdaq data and shows what "filled on touch" backtests get wrong.**

**[Open the interactive replay](https://noe2971.github.io/tickforge/)**: four minutes of real order flow, with a simulated order's live place in the queue.

[![Replay viewer: a 100-share order inside the queue at its price](docs/img/viewer.png)](https://noe2971.github.io/tickforge/)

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

Two market-making strategies (a symmetric quoter one tick inside the spread, and Avellaneda-Stoikov) on AAPL, MSFT, INTC and COLB, 30 January 2019, quoting 09:35 to 15:55, under both fill models and five latencies from 0 to 10 ms. That is 80 runs, all valid, all reported ([full report](results/mm_study/report.md)). These are trial 2, the pre-registered run. An audit later fixed two strategy bugs as trials 3 and 4 ([below](#corrections-after-an-audit-trials-3-and-4)). The first four findings hold in both; the latency finding holds only in part in trial 4.

- **Neither strategy was profitable that day.** Net P&L was negative in 59 of 80 runs, and in 72 of 80 before the assumed maker rebate.
- **The naive model overstates fill rates in every case**: higher than queue-aware in 40 of 40 pairs of runs.
- **It misstates P&L in both directions.** Naive minus queue-aware P&L was positive in 33 pairs and negative in 7. For the symmetric quoter on AAPL, which loses money per share even under the naive model, the extra volume the naive model invents makes its loss larger (-$9,025.90 against -$6,593.82).
- **Fills are adversely selected, but most of the instant move is mechanical.** The midpoint markout is negative at horizon zero and at one second in all 80 runs. Horizon zero spans one nanosecond, so it measures the fill event itself, not anyone reacting to it. On its own, the message that filled us is 40% to 93% of it in the queue-aware runs at zero latency (78% pooled): the trade also took the last shares at our price, or the order that would have traded with us still shows as the new best price in the real feed. The move *after* the event has no such mechanical part, and it is against the fill in all 80 runs (−0.15 to −0.88 cents per share by one second, queue-aware, zero latency). That is the adverse selection proper ([split](results/mm_study/markout_decomposition.csv), method in [`PROGRESS.md`](PROGRESS.md), Rule S).
- **Higher latency raises the fill *rate*, mostly by quoting less, and lowers profit per filled share.** From zero latency to 10 ms the queue-aware fill rate rose in all 8 strategy and stock pairs, but filled shares fell in 5 of 8: shares quoted fell in 7 of 8. Fills from a real order arriving at our stale price rose in 8 of 8, fills from real trades fell in 7 of 8, and profit per filled share fell in 6 of 8. The two exceptions are COLB, whose 20 runs range from −$218.10 to +$129.80, set mostly by the inventory held at 15:55.

At zero latency, which no real system has; it bounds the queue effect, and every latency is in the [report](results/mm_study/report.md) (P&L in dollars at 15:55; fill rate = filled shares over shares quoted):

| Strategy | Stock | P&L naive | P&L queue-aware | Fill rate naive | Fill rate queue-aware |
|---|---|---:|---:|---:|---:|
| Symmetric | AAPL | -9,025.90 | -6,593.82 | 22.82% | 10.02% |
| Symmetric | MSFT | -1,076.00 | -1,459.28 | 32.13% | 17.32% |
| Symmetric | INTC | 238.00 | -266.66 | 44.99% | 27.86% |
| Symmetric | COLB | -218.10 | -135.00 | 17.82% | 7.62% |
| Avellaneda-Stoikov | AAPL | -5,614.50 | -8,755.09 | 12.67% | 7.32% |
| Avellaneda-Stoikov | MSFT | 345.20 | -1,058.02 | 33.62% | 24.36% |
| Avellaneda-Stoikov | INTC | 214.00 | -358.29 | 47.87% | 33.77% |
| Avellaneda-Stoikov | COLB | 5.70 | 51.95 | 6.29% | 2.25% |

Charts, per-latency tables and markout curves: the [interactive results](https://noe2971.github.io/tickforge/#results) and the [two-page write-up](docs/writeup.md).

## Corrections after an audit: trials 3 and 4

An audit before publishing found two bugs in the strategies. Each fix ran as a new trial, with its rules and hypotheses committed before it ran ([`PROGRESS.md`](PROGRESS.md), Rules T and U). Trial 2 is unchanged and stays the headline because it was pre-registered; rerunning it reproduces its CSVs byte for byte. Reports: [trial 3](results/mm_study/trial_3/report.md), [trial 4](results/mm_study/trial_4/report.md).

- **Trial 3: the inventory limit holds.** Orders are now sized from the position plus every order still open on that side, including one whose replacement is in flight. Maximum |inventory| is 500 in all 80 runs (trial 2: 20 runs above 500, up to 590). Every count in the bullets above is unchanged except one (shares quoted fell in 8 of 8 pairs, not 7), and queue-aware P&L at zero latency moved by only −$47.92 to +$40.41.
- **Trial 4: Avellaneda-Stoikov rounds the way its rule says.** The rule rounds quotes away from the midpoint. Trial 2's code rounded to the nearest cent, which moves a quote toward the midpoint about half the time. On these one-tick stocks that often put the quote at the best price instead of a tick behind it. The symmetric quoter does not round and is identical to trial 3. Avellaneda-Stoikov at zero latency, trial 3 → trial 4:

| Stock | Fill rate naive | Fill rate queue-aware | P&L naive ($) | P&L queue-aware ($) |
|---|---:|---:|---:|---:|
| AAPL | 12.67% → 5.50% | 7.30% → 3.50% | −5,614.50 → −1,349.60 | −8,725.65 → −4,340.48 |
| MSFT | 33.62% → 3.31% | 24.28% → 2.01% | 345.20 → −380.40 | −1,025.91 → −532.84 |
| INTC | 47.87% → 2.10% | 33.58% → 1.67% | 214.00 → −22.20 | −348.87 → −60.97 |
| COLB | 6.29% → 3.37% | 2.24% → 1.26% | 5.70 → 70.20 | 50.06 → 88.10 |

Still true in trial 4:
- naive fill rate above queue-aware in 40 of 40 pairs;
- naive minus queue-aware P&L of both signs (31 positive, 9 negative);
- midpoint markout negative at horizon zero and at one second in all 80 runs, and the drift after the event negative in all 80;
- net P&L negative in 65 of 80 runs (70 before the rebate).

What changes: from zero to 10 ms the fill rate still rose in 8 of 8 pairs and fills from a real order arriving at our price still rose in 8 of 8, but filled shares fell in only 2 of 8, fills from real trades in 5 of 8, and profit per filled share in 5 of 8. Trial 2's Avellaneda-Stoikov numbers above should be read with this table next to them.

## Limitations

- **One day of data, four stocks.** There are no significance tests, and nothing here separates an edge from noise. One trading day cannot.
- **No hidden liquidity.** Nasdaq's non-displayed orders cannot be placed in the queue. Hidden trades (`P`) and crosses (`Q`) never fill a queue-aware order.
- **A real order arriving at our price is assumed to trade with us.** If a real order is added on the other side at or through our resting price (with nothing ahead of us), we fill. A post-only order would have been rejected or repriced instead, so these fills are an upper bound. They are 2.3% to 48.8% of queue-aware fills, a larger share at 10 ms than at zero latency in all 8 strategy and stock pairs, so the latency result above leans on this assumption.
- **Simplified fees.** Taker fee $0.0030 per share (the Reg NMS cap), maker rebate $0.0020 per share (an assumed middle value; the exact 2019 tier was not verified). The strategies only post, so in practice only the rebate applies. Every run also reports P&L before fees. Regulatory fees on sales (SEC Section 31, FINRA TAF) and clearing costs are not modelled; they could only lower P&L.
- **Our orders do not affect the market.** A real order behind our filled shadow order still trades exactly as in the feed.
- **COLB's P&L is decided by end-of-day inventory.** Every COLB run ended with 300 to 500 shares marked at the 15:55 midpoint, so a few cents of price move set its sign.
- **The inventory limit leaked in trial 2.** It was checked against the position reported to the strategy, so fills in flight could pass it: 20 of the 40 queue-aware runs went past 500 (up to 590). Fixed in trial 3 (largest |inventory| 500 in all 80 runs).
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
tools/run_mm_study.sh 2                                                    # the 80-run study, needs mains power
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
