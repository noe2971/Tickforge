#pragma once
// Replay export for the static viewer (PROGRESS.md, Rule R).
//
// One pass over a real ITCH file drives one Simulator per "track" (the viewer
// uses two: queue-aware and naive "filled on touch") in lockstep. After every
// real message of the chosen stock inside the window, the recorder looks at
//
//   * the real book (top kReplayLevels levels per side), which is the same in
//     every track because shadow orders never change it, and
//   * the resting shadow orders of each track: price, open shares and `ahead`,
//     the real shares in front of the order in its queue,
//
// and keeps the frame if something a viewer could see has changed.
//
// A frame is taken *after* the message it is labelled with has been applied,
// so it contains nothing stamped later than that message (the same
// no-future-data rule as the simulator). The exporter never decides anything
// for a strategy: it only reads what the Simulator already computed.

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "tickforge/sim/simulator.hpp"
#include "tickforge/sim/strategy.hpp"

namespace tickforge::sim {

inline constexpr std::size_t kReplayLevels = 6;

struct ReplayLevel {
    Price price = 0;
    std::uint64_t shares = 0;
    friend bool operator==(const ReplayLevel&, const ReplayLevel&) = default;
};

// The real message a frame is labelled with. type 'O' = the opening frame
// (the book before the first message of the window).
struct ReplayEvent {
    char type = 'O';
    Side side = Side::buy;  // 'A','F','E','C','X','D','U','P': the order's side
    Price price = 0;        // A/F/U: order price; E/X/D: the order's price; C: execution price; P/Q: trade price
    std::uint64_t shares = 0;
    char flag = 0;          // C: printable Y/N; Q: cross type
    friend bool operator==(const ReplayEvent&, const ReplayEvent&) = default;
};

struct ReplayOrder {
    ShadowId id = 0;
    Side side = Side::buy;
    Price price = 0;
    Qty open = 0;
    std::uint64_t ahead = 0;  // real shares in front of it in the queue
    friend bool operator==(const ReplayOrder&, const ReplayOrder&) = default;
};

struct ReplayFrame {
    std::uint64_t ts = 0;  // exchange time of the message (ns after midnight ET); the opening frame: window start
    ReplayEvent event;
    std::vector<ReplayLevel> bids, asks;          // best first, at most kReplayLevels
    std::vector<std::vector<ReplayOrder>> orders; // per track, sorted by id
    bool ts_shared = false;  // another message of the stock has the same timestamp (verification skips these)
};

struct ReplayFill {
    std::uint64_t ts = 0;
    ShadowId id = 0;
    Side side = Side::buy;
    Price price = 0;
    Qty qty = 0;
    char trigger = 0;  // message type that caused it; 'T' = taking on arrival
    Liquidity liquidity = Liquidity::maker;
    Micros fee = 0;    // paid (positive) or rebate received (negative)
};

struct ReplayTrack {
    std::string name;
    FillModel model = FillModel::queue_aware;
    SimStats stats;
    Micros final_cash = 0;
    std::int64_t final_inventory = 0;
    Micros final_mtm = 0;
    std::vector<ReplayFill> fills;
};

struct ReplayData {
    std::string symbol;
    std::string date;  // free label for the viewer, e.g. "2019-01-30"
    std::uint64_t start_ns = 0, end_ns = 0;
    std::uint64_t order_latency_ns = 0, market_data_latency_ns = 0;
    std::uint64_t window_messages = 0;  // book messages of the stock with start <= ts < end (every one counted)
    std::uint64_t book_mismatches = 0;  // frames where two tracks disagreed on the real book (must be 0)
    std::vector<ReplayFrame> frames;
    std::vector<ReplayTrack> tracks;
};

struct ReplayTrackSpec {
    std::string name;
    FillModel model = FillModel::queue_aware;
};

struct ReplaySpec {
    std::string symbol;
    std::string date;  // free label copied into the export
    std::uint64_t start_ns = 0;  // strategies start here; frames from here
    std::uint64_t end_ns = 0;    // run end: shadow orders cancelled; frames stop before it
    std::uint64_t order_latency_ns = 100'000;
    std::uint64_t market_data_latency_ns = 0;
    std::vector<ReplayTrackSpec> tracks;
    // One fresh strategy per track.
    std::function<std::unique_ptr<Strategy>()> make_strategy;
};

// Runs the spec over a .tfc, .gz or raw ITCH file.
ReplayData export_replay(const std::string& path, const ReplaySpec& spec);

// ---- Choosing the window (Rule R) -----------------------------------------------

// Number of book messages (A, F, E, C, X, D, U) of `symbol` in each minute of
// the day; index = minutes after midnight (always 1440 entries).
std::vector<std::uint64_t> book_messages_per_minute(const std::string& path, std::string_view symbol);

struct BusyWindow {
    std::uint64_t start_minute = 0;  // minutes after midnight
    std::uint64_t messages = 0;
    std::size_t candidates = 0;      // how many whole-minute starts were compared
};

// The window of `length_minutes` whole minutes with the most messages among
// starts first_start_minute..last_start_minute (inclusive); ties go to the
// earliest start. Throws std::invalid_argument on an empty or out-of-range search.
BusyWindow busiest_window(const std::vector<std::uint64_t>& per_minute, std::uint64_t first_start_minute,
                          std::uint64_t last_start_minute, std::uint64_t length_minutes);

// ---- Checking an export -----------------------------------------------------------

struct ReplayVerification {
    std::size_t checked = 0;     // frames compared with the reference engine
    std::size_t skipped = 0;     // frames skipped because another message shares their timestamp
    std::size_t mismatched = 0;  // must be 0
};

// For every frame whose timestamp no other message of the stock shares,
// compares its levels with top_levels_at(path, symbol, ts + 1, levels,
// Engine::reference): the independent engine and the independent
// "nothing at or after T" code path (PROGRESS.md Rule F).
ReplayVerification verify_replay(const std::string& path, const ReplayData& data);

// ---- Writing the viewer's data file --------------------------------------------------

// `window.<variable> = { ... };` : integers only (prices in $0.0001, times in
// ns after the window start, money in micro-dollars). A viewer opened from a
// plain file can load it with <script src>, no server needed.
std::string replay_to_js(const ReplayData& data, const std::string& variable);

}  // namespace tickforge::sim
