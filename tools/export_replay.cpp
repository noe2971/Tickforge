// export_replay: writes the data file behind the static replay viewer
// (PROGRESS.md, Rule R).
//
//   export_replay <file.tfc> <SYMBOL> <out.js> [--date YYYY-MM-DD]
//                 [--start HH:MM:SS --minutes N]
//
// Without --start the window is chosen by the Rule R rule: the 4-minute,
// whole-minute window with the most book messages of the stock among starts
// from 10:00:00 to 15:26:00 ET, counted from the feed alone (no simulator run
// is looked at). --start/--minutes exist for tests and debugging; the shipped
// file uses the rule.
//
// Strategy: JoinBestQuoter(100, 500) as in Rule L, order latency 100 us,
// market-data latency 0. Two tracks in one pass: queue-aware and naive.

#include <cstdio>
#include <fstream>
#include <iostream>
#include <string>

#include "tickforge/book/top_levels.hpp"
#include "tickforge/sim/replay_export.hpp"
#include "tickforge/sim/strategies.hpp"

using namespace tickforge;
using namespace tickforge::sim;

namespace {
constexpr std::uint64_t kMinute = 60'000'000'000ULL;

std::string clock_of(std::uint64_t ns) {
    char b[32];
    const std::uint64_t s = ns / 1'000'000'000ULL;
    std::snprintf(b, sizeof b, "%02llu:%02llu:%02llu", static_cast<unsigned long long>(s / 3600),
                  static_cast<unsigned long long>(s / 60 % 60), static_cast<unsigned long long>(s % 60));
    return b;
}
}  // namespace

int main(int argc, char** argv) {
    if (argc < 4) {
        std::cerr << "usage: export_replay <file.tfc> <SYMBOL> <out.js> [--date YYYY-MM-DD] [--start HH:MM:SS --minutes N]\n";
        return 2;
    }
    const std::string path = argv[1], symbol = argv[2], out_path = argv[3];
    std::string date = "2019-01-30";
    std::string start_text;
    std::uint64_t minutes = 4;
    for (int i = 4; i < argc; ++i) {
        const std::string a = argv[i];
        if (a == "--date" && i + 1 < argc) date = argv[++i];
        else if (a == "--start" && i + 1 < argc) start_text = argv[++i];
        else if (a == "--minutes" && i + 1 < argc) minutes = std::stoull(argv[++i]);
        else {
            std::cerr << "unknown argument: " << a << "\n";
            return 2;
        }
    }

    try {
        std::uint64_t start_ns = 0;
        if (start_text.empty()) {
            const auto per_minute = book_messages_per_minute(path, symbol);
            const BusyWindow w = busiest_window(per_minute, 10 * 60, 15 * 60 + 26, minutes);
            start_ns = w.start_minute * kMinute;
            std::cout << "window rule: busiest " << minutes << "-minute window among " << w.candidates
                      << " whole-minute starts (10:00 to 15:26): starts " << clock_of(start_ns) << " with "
                      << w.messages << " " << symbol << " book messages\n";
        } else {
            const auto t = book::parse_time_of_day(start_text);
            if (!t) {
                std::cerr << "bad --start time\n";
                return 2;
            }
            start_ns = *t;
            std::cout << "window given explicitly: starts " << clock_of(start_ns) << "\n";
        }

        ReplaySpec spec;
        spec.symbol = symbol;
        spec.date = date;
        spec.start_ns = start_ns;
        spec.end_ns = start_ns + minutes * kMinute;
        spec.order_latency_ns = 100'000;
        spec.market_data_latency_ns = 0;
        spec.tracks = {{"queue_aware", FillModel::queue_aware}, {"naive", FillModel::naive_touch}};
        spec.make_strategy = [] { return std::make_unique<JoinBestQuoter>(100, 500); };

        const ReplayData data = export_replay(path, spec);
        const ReplayVerification ver = verify_replay(path, data);

        std::cout << "window " << clock_of(spec.start_ns) << " to " << clock_of(spec.end_ns) << " ET: "
                  << data.window_messages << " book/trade messages of " << symbol << ", " << data.frames.size()
                  << " frames kept (including the opening frame)\n";
        std::cout << "verification against ReferenceBook + top_levels_at: " << ver.checked << " frames checked, "
                  << ver.skipped << " skipped (timestamp shared with another message), " << ver.mismatched
                  << " mismatched\n";
        std::cout << "real book differed between the two tracks in " << data.book_mismatches << " frames\n";
        bool valid = ver.mismatched == 0 && data.book_mismatches == 0;
        for (const ReplayTrack& t : data.tracks) {
            std::cout << t.name << ": orders sent " << t.stats.orders_sent << ", accepted " << t.stats.accepted
                      << ", fills " << t.stats.fills << ", filled shares " << t.stats.filled_shares
                      << ", end inventory " << t.final_inventory << ", P&L at window end $"
                      << static_cast<double>(t.final_mtm) / 1e6 << ", queue anomalies "
                      << t.stats.anomaly_exec_with_ahead + t.stats.anomaly_cross_add_with_ahead
                      << ", ahead underflows " << t.stats.ahead_underflow << ", look-ahead violations "
                      << t.stats.lookahead_violations << "\n";
            if (t.stats.ahead_underflow != 0 || t.stats.lookahead_violations != 0) valid = false;
            if (t.fills.size() != t.stats.fills) valid = false;
        }
        for (std::size_t i = 1; i < data.frames.size(); ++i)
            if (data.frames[i].ts < data.frames[i - 1].ts) valid = false;
        if (!valid) {
            std::cerr << "INVALID export: a Rule R check failed; nothing written\n";
            return 1;
        }

        const std::string js = replay_to_js(data, "TICKFORGE_REPLAY");
        std::ofstream(out_path, std::ios::binary) << js;
        std::cout << "wrote " << out_path << ": " << js.size() << " bytes\n";
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << "\n";
        return 1;
    }
    return 0;
}
