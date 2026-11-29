#!/usr/bin/env bash
# Reruns a logged trial of the Step 4 study (PROGRESS.md, Rules S and V) into a
# scratch folder, without touching the trials log, and checks that every CSV it
# writes equals the committed one byte for byte (the five study CSVs, plus
# markout_decomposition.csv when the trial folder already has one). Only if all
# of them match is the rerun's markout_decomposition.csv (Rule S) copied next to
# the committed results. Writes <trial folder>/reproduction_log.txt either way.
#
#   tools/reproduce_mm_study.sh <trial_number>
#
# No time is measured, so mains power is not required (Rule S); the power state
# is recorded at the start and the end.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
source tools/bench_env.sh

trial="${1:?usage: tools/reproduce_mm_study.sh <trial_number>}"
if [[ "$trial" == "2" ]]; then committed="results/mm_study"; else committed="results/mm_study/trial_${trial}"; fi
data="data/01302019_AAPL_MSFT_INTC_COLB.tfc"
scratch="build/mm_study_reproduce_${trial}"
[[ -f "$data" ]] || { echo "missing $data (see data/README.md)" >&2; exit 1; }
[[ -f "$committed/runs.csv" ]] || { echo "no committed results for trial $trial in $committed" >&2; exit 1; }

commit="$(git rev-parse --short HEAD)"
if [[ -n "$(git status --porcelain -- src include tools CMakeLists.txt)" ]]; then commit="${commit}-dirty"; fi

cmake --preset release > /dev/null
cmake --build --preset release --target mm_study -j "$(getconf _NPROCESSORS_ONLN)" > /dev/null

rm -rf "$scratch"
start_state="$(power_state)"; start_detail="$(power_detail)"; start_time="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
build/release/tools/mm_study --reproduce "$data" "$scratch" research/trials.jsonl "$trial" "$commit"
end_state="$(power_state)"; end_detail="$(power_detail)"; end_time="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

status=0
{
    echo "reproduction of trial: $trial"
    echo "commit: $commit"
    echo "start: $start_time  $start_state  ($start_detail)"
    echo "end:   $end_time  $end_state  ($end_detail)"
    files=(runs.csv markouts.csv headline_latency0.csv invented_profit.csv latency_curve.csv)
    # A folder that already has the Rule S split (trials 3 on) is checked on it too.
    [[ -f "$committed/markout_decomposition.csv" ]] && files+=(markout_decomposition.csv)
    for f in "${files[@]}"; do
        if cmp -s "$scratch/$f" "$committed/$f"; then echo "$f: identical to $committed/$f"; else echo "$f: DIFFERS from $committed/$f"; fi
    done
} > "$scratch/reproduction_log.txt"
grep -q "DIFFERS" "$scratch/reproduction_log.txt" && status=1
if (( status == 0 )); then
    cp "$scratch/markout_decomposition.csv" "$committed/markout_decomposition.csv"
    echo "all compared CSVs identical: copied markout_decomposition.csv to $committed/" >> "$scratch/reproduction_log.txt"
else
    echo "a CSV differs: markout_decomposition.csv NOT copied (Rule S)" >> "$scratch/reproduction_log.txt"
fi
cp "$scratch/reproduction_log.txt" "$committed/reproduction_log.txt"
cat "$committed/reproduction_log.txt"
exit "$status"
