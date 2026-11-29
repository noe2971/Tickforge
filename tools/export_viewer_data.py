#!/usr/bin/env python3
"""Copies the Step 4 study numbers the viewer needs into docs/data/study.js.

Reads only results/mm_study/{latency_curve,invented_profit,markouts,runs,
markout_decomposition}.csv of trial 4 (results/mm_study/trial_4/) and writes their values unchanged (numbers parsed,
never recomputed or rounded), so every chart and every count in the page's text can be
traced to a CSV in results/. See PROGRESS.md, Rule R and its amendments.

    python3 tools/export_viewer_data.py            # from the repository root
"""
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "results" / "mm_study" / "trial_4"  # the headline trial (PROGRESS.md, headline moved to trial 4)
OUT = ROOT / "docs" / "data" / "study.js"
VARIABLE = "TICKFORGE_STUDY"


def rows(name):
    with open(SRC / name, newline="") as f:
        return list(csv.DictReader(f))


def num(text):
    if text == "":
        return None  # undefined in the CSV, e.g. a share of a total that is exactly 0
    value = float(text)
    return int(value) if value == int(value) and "." not in text else value


def build():
    key = lambda r: (r["strategy"], r["symbol"], r["fill_model"], r["latency_ns"])
    detail = {key(r): r for r in rows("runs.csv")}
    runs = []
    for r in rows("latency_curve.csv"):
        d = detail[key(r)]
        runs.append({
            "strategy": r["strategy"], "symbol": r["symbol"], "model": r["fill_model"],
            "latency_ns": int(r["latency_ns"]), "pnl_usd": num(r["pnl_usd"]), "fill_rate": num(r["fill_rate"]),
            "fills": int(r["fills"]), "filled_shares": int(r["filled_shares"]),
            "accepted_shares": int(d["accepted_shares"]),
            "fills_by_exec": int(d["fills_by_exec_E"]) + int(d["fills_by_exec_C"]),
            "fills_by_crossing_add": int(d["fills_by_crossing_add"]),
        })
    split = [
        {
            "strategy": r["strategy"], "symbol": r["symbol"], "model": r["fill_model"],
            "latency_ns": int(r["latency_ns"]), "trigger_class": r["trigger_class"], "fills": int(r["fills"]),
            "h0_cents": num(r["h0_cents"]), "trigger_cents": num(r["trigger_cents"]),
            "same_ns_cents": num(r["same_ns_cents"]), "drift_1s_cents": num(r["drift_cents_1000000000ns"]),
            "trigger_share": num(r["trigger_share_of_h0"]),
        }
        for r in rows("markout_decomposition.csv")
        if int(r["fills"]) > 0 and (r["trigger_class"] == "all" or int(r["latency_ns"]) == 0)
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
        "source": "results/mm_study/trial_4/ (trial 4): latency_curve.csv, invented_profit.csv, markouts.csv (latency 0 rows), "
                  "runs.csv (accepted shares, fill triggers), markout_decomposition.csv (class all, and every class at latency 0)",
        "latencies_ns": sorted({r["latency_ns"] for r in runs}),
        "horizons_ns": sorted({m["horizon_ns"] for m in markouts}),
        "runs": runs, "invented": invented, "markouts": markouts, "split": split,
    }


def main():
    text = "window.%s = %s;\n" % (VARIABLE, json.dumps(build(), separators=(",", ":")))
    OUT.write_text(text)
    print("wrote %s (%d bytes)" % (OUT.relative_to(ROOT), len(text)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
