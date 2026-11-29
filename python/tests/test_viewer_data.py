"""The data files behind the static viewer (docs/data/) against their sources.

study.js must be a verbatim copy of numbers in results/mm_study/trial_4/*.csv (the headline trial); replay_colb.js must
satisfy the invariants the exporter promises (PROGRESS.md, Rule R). Both files are tracked
in git, so these tests never skip.
"""
import csv
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "docs" / "data"


def load_js(name, variable):
    text = (DATA / name).read_text()
    prefix = "window.%s = " % variable
    assert text.startswith(prefix), "unexpected start of %s" % name
    assert text.rstrip().endswith(";")
    return json.loads(text[len(prefix):].rstrip().rstrip(";"))


def opt_float(text):
    return None if text == "" else float(text)


def csv_rows(name):
    with open(ROOT / "results" / "mm_study" / "trial_4" / name, newline="") as f:
        return list(csv.DictReader(f))


# ---- study.js -----------------------------------------------------------------------------

def test_study_runs_equal_latency_curve_csv():
    study = load_js("study.js", "TICKFORGE_STUDY")
    src = csv_rows("latency_curve.csv")
    assert len(study["runs"]) == len(src) == 80
    for got, row in zip(study["runs"], src):
        assert got["strategy"] == row["strategy"] and got["symbol"] == row["symbol"]
        assert got["model"] == row["fill_model"]
        assert got["latency_ns"] == int(row["latency_ns"])
        assert got["pnl_usd"] == float(row["pnl_usd"])
        assert got["fill_rate"] == float(row["fill_rate"])
        assert got["fills"] == int(row["fills"]) and got["filled_shares"] == int(row["filled_shares"])


def test_study_invented_profit_equals_csv_and_is_naive_minus_queue_aware():
    study = load_js("study.js", "TICKFORGE_STUDY")
    src = csv_rows("invented_profit.csv")
    assert len(study["invented"]) == len(src) == 40
    for got, row in zip(study["invented"], src):
        assert got["invented_profit_usd"] == float(row["invented_profit_usd"])
        assert got["pnl_naive_usd"] == float(row["pnl_naive_usd"])
        assert got["pnl_queue_aware_usd"] == float(row["pnl_queue_aware_usd"])
        assert abs(got["pnl_naive_usd"] - got["pnl_queue_aware_usd"] - got["invented_profit_usd"]) < 0.006


def test_study_markouts_equal_csv_rows_at_latency_zero():
    study = load_js("study.js", "TICKFORGE_STUDY")
    src = [r for r in csv_rows("markouts.csv") if int(r["latency_ns"]) == 0]
    assert len(study["markouts"]) == len(src) == 112  # 2 strategies x 4 symbols x 2 models x 7 horizons
    for got, row in zip(study["markouts"], src):
        assert got["horizon_ns"] == int(row["horizon_ns"])
        assert got["mid_cents"] == float(row["markout_mid_cents"])
        assert got["vs_fill_cents"] == float(row["markout_vs_fill_cents"])


def test_study_run_details_equal_runs_csv():
    study = load_js("study.js", "TICKFORGE_STUDY")
    src = {(r["strategy"], r["symbol"], r["fill_model"], int(r["latency_ns"])): r for r in csv_rows("runs.csv")}
    for got in study["runs"]:
        row = src[(got["strategy"], got["symbol"], got["model"], got["latency_ns"])]
        assert got["accepted_shares"] == int(row["accepted_shares"])
        assert got["fills_by_exec"] == int(row["fills_by_exec_E"]) + int(row["fills_by_exec_C"])
        assert got["fills_by_crossing_add"] == int(row["fills_by_crossing_add"])


def test_study_split_equals_markout_decomposition_csv():
    study = load_js("study.js", "TICKFORGE_STUDY")
    src = [r for r in csv_rows("markout_decomposition.csv")
           if int(r["fills"]) > 0 and (r["trigger_class"] == "all" or int(r["latency_ns"]) == 0)]
    assert len(study["split"]) == len(src)
    assert sum(1 for s in study["split"] if s["trigger_class"] == "all") == 80
    for got, row in zip(study["split"], src):
        assert (got["strategy"], got["symbol"], got["model"]) == (row["strategy"], row["symbol"], row["fill_model"])
        assert got["latency_ns"] == int(row["latency_ns"]) and got["trigger_class"] == row["trigger_class"]
        assert got["fills"] == int(row["fills"])
        assert got["h0_cents"] == opt_float(row["h0_cents"])
        assert got["trigger_cents"] == opt_float(row["trigger_cents"])
        assert got["same_ns_cents"] == opt_float(row["same_ns_cents"])
        assert got["drift_1s_cents"] == opt_float(row["drift_cents_1000000000ns"])
        assert got["trigger_share"] == opt_float(row["trigger_share_of_h0"])


def test_study_exporter_is_reproducible():
    before = (DATA / "study.js").read_text()
    subprocess.run([sys.executable, str(ROOT / "tools" / "export_viewer_data.py")], check=True, capture_output=True)
    assert (DATA / "study.js").read_text() == before, "docs/data/study.js is stale: rerun tools/export_viewer_data.py"


# ---- replay_colb.js -------------------------------------------------------------------------

def test_replay_meta_and_checks_recorded_by_the_exporter():
    raw = load_js("replay_colb.js", "TICKFORGE_REPLAY")
    m = raw["meta"]
    assert m["symbol"] == "COLB" and m["levels"] == 6
    assert m["end_ns"] - m["start_ns"] == 4 * 60 * 10**9
    assert m["frames"] == len(raw["frames"])
    assert len(m["tracks"]) == 2
    for t in m["tracks"]:
        assert t["lookahead_violations"] == 0 and t["ahead_underflows"] == 0 and t["queue_anomalies"] == 0


def test_replay_frames_are_ordered_uncrossed_and_integer_only():
    raw = load_js("replay_colb.js", "TICKFORGE_REPLAY")
    bids, asks = [], []
    last_t = -1
    for f in raw["frames"]:
        t, typ, side, price, shares, flag, b, a, orders = f
        assert t >= last_t
        last_t = t
        assert typ in "OAFECXDUPQ"
        assert all(isinstance(x, int) for x in (t, side, price, shares))
        if b is not None:
            bids = b
        if a is not None:
            asks = a
        if bids and asks:
            assert bids[0] < asks[0], "crossed book at t=%d" % t
        for lev in (bids, asks):
            assert len(lev) % 2 == 0 and len(lev) <= 12
            assert all(isinstance(x, int) for x in lev)
        assert orders is None or len(orders) == 2


def test_replay_fills_match_track_totals():
    raw = load_js("replay_colb.js", "TICKFORGE_REPLAY")
    for idx, t in enumerate(raw["meta"]["tracks"]):
        mine = [f for f in raw["fills"] if f[0] == idx]
        assert len(mine) == t["fills"]
        assert sum(f[5] for f in mine) == t["filled_shares"]


def test_replay_file_is_small():
    assert (DATA / "replay_colb.js").stat().st_size < 500_000
