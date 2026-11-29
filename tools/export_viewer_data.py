#!/usr/bin/env python3
"""Copies the Step 4 study numbers the viewer charts need into docs/data/study.js.

Reads only results/mm_study/{latency_curve,invented_profit,markouts}.csv and writes
their values unchanged (numbers parsed, never recomputed or rounded), so every chart
on the page can be traced to a CSV in results/. See PROGRESS.md, Rule R.

    python3 tools/export_viewer_data.py            # from the repository root
"""
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "results" / "mm_study"
OUT = ROOT / "docs" / "data" / "study.js"
VARIABLE = "TICKFORGE_STUDY"


def rows(name):
    with open(SRC / name, newline="") as f:
        return list(csv.DictReader(f))


def num(text):
    value = float(text)
    return int(value) if value == int(value) and "." not in text else value


def build():
    runs = [
        {
            "strategy": r["strategy"], "symbol": r["symbol"], "model": r["fill_model"],
            "latency_ns": int(r["latency_ns"]), "pnl_usd": num(r["pnl_usd"]), "fill_rate": num(r["fill_rate"]),
            "fills": int(r["fills"]), "filled_shares": int(r["filled_shares"]),
        }
        for r in rows("latency_curve.csv")
    ]
    invented = [
        {
            "strategy": r["strategy"], "symbol": r["symbol"], "latency_ns": int(r["latency_ns"]),
            "pnl_naive_usd": num(r["pnl_naive_usd"]), "pnl_queue_aware_usd": num(r["pnl_queue_aware_usd"]),
            "invented_profit_usd": num(r["invented_profit_usd"]),
        }
        for r in rows("invented_profit.csv")
    ]
    markouts = [
        {
            "strategy": r["strategy"], "symbol": r["symbol"], "model": r["fill_model"],
            "horizon_ns": int(r["horizon_ns"]), "mid_cents": num(r["markout_mid_cents"]),
            "vs_fill_cents": num(r["markout_vs_fill_cents"]),
        }
        for r in rows("markouts.csv")
        if int(r["latency_ns"]) == 0  # the curves are shown at latency 0
    ]
    return {
        "source": "results/mm_study/latency_curve.csv, invented_profit.csv, markouts.csv (latency 0 rows)",
        "latencies_ns": sorted({r["latency_ns"] for r in runs}),
        "horizons_ns": sorted({m["horizon_ns"] for m in markouts}),
        "runs": runs, "invented": invented, "markouts": markouts,
    }


def main():
    text = "window.%s = %s;\n" % (VARIABLE, json.dumps(build(), separators=(",", ":")))
    OUT.write_text(text)
    print("wrote %s (%d bytes)" % (OUT.relative_to(ROOT), len(text)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
