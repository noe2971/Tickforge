// Replay export for the static viewer (PROGRESS.md, Rule R), on hand-built
// streams where the right queue position and fill time are known in advance.

#include <gtest/gtest.h>

#include <algorithm>
#include <string>

#include "sim_test_util.hpp"
#include "tickforge/book/top_levels.hpp"
#include "tickforge/sim/replay_export.hpp"

using namespace tickforge;
using namespace tickforge::sim;
using namespace tickforge::test::simu;
using namespace tickforge::test::itchmsg;
using tickforge::test::Bytes;
using tickforge::test::TempFile;

namespace {

const std::uint32_t P1000 = px(10.00), P1001 = px(10.01), P999 = px(9.99), P998 = px(9.98), P1005 = px(10.05);

ReplaySpec spec_for(std::uint64_t start, std::uint64_t end, std::vector<ScheduledAction> plan,
                    std::uint64_t order_latency = 0) {
    ReplaySpec s;
    s.symbol = kSym;
    s.date = "2019-01-30";
    s.start_ns = start;
    s.end_ns = end;
    s.order_latency_ns = order_latency;
    s.tracks = {{"queue_aware", FillModel::queue_aware}, {"naive", FillModel::naive_touch}};
    s.make_strategy = [plan] { return std::make_unique<ScheduledOrders>(plan); };
    return s;
}

// Real book: 500 shares of bids at 10.00 (refs 1 and 2: 200 and 300), 500 offered at 10.01.
// We (a shadow buy of 100 at 10.00, sent at t = 150) will queue behind all 500.
std::vector<Bytes> queue_day() {
    std::vector<Bytes> m = prologue();
    m.push_back(add(kLoc, 10, 1, 'B', 200, kSym, P1000));
    m.push_back(add(kLoc, 20, 2, 'B', 300, kSym, P1000));
    m.push_back(add(kLoc, 25, 3, 'S', 500, kSym, P1001));
    m.push_back(add(kLoc, 120, 4, 'B', 50, kSym, P999));       // inside the window, new level
    m.push_back(add(kLoc, 200, 5, 'B', 100, kSym, P998));      // the shadow order has arrived by now
    m.push_back(executed(kLoc, 300, 1, 200));                  // 200 ahead of us trade
    m.push_back(executed(kLoc, 400, 2, 300));                  // the other 300
    m.push_back(add(kLoc, 500, 6, 'B', 40, kSym, P1000));      // behind us
    m.push_back(executed(kLoc, 600, 6, 40));                   // behind us trades: we fill
    m.push_back(add(kLoc, 700, 7, 'S', 100, kSym, P1005));
    return m;
}

const ReplayFrame* frame_at(const ReplayData& d, std::uint64_t ts) {
    for (const ReplayFrame& f : d.frames)
        if (f.ts == ts && f.event.type != 'O') return &f;
    return nullptr;
}

}  // namespace

// ---- Window choice ------------------------------------------------------------------------

TEST(ReplayWindow, BusiestWindowPicksTheMostMessagesAndTiesGoToTheEarliest) {
    std::vector<std::uint64_t> m(1440, 0);
    m[600] = 5; m[601] = 5;           // window 600..603: 10
    m[700] = 6; m[701] = 4;           // window 700..703: 10 (a tie, later)
    m[800] = 11;                      // window 797..800 .. 800..803: 11
    const BusyWindow w = busiest_window(m, 600, 926, 4);
    EXPECT_EQ(w.start_minute, 797u) << "first start whose window holds minute 800 (earliest of the ties)";
    EXPECT_EQ(w.messages, 11u);
    EXPECT_EQ(w.candidates, 327u);
    // Only starts inside the search range count, even if a better window starts outside it.
    m[595] = 100;
    EXPECT_EQ(busiest_window(m, 600, 926, 4).start_minute, 797u);
    EXPECT_EQ(busiest_window(m, 592, 926, 4).start_minute, 592u);
}

TEST(ReplayWindow, BusiestWindowRejectsBadSearches) {
    std::vector<std::uint64_t> m(1440, 1);
    EXPECT_THROW(busiest_window(m, 10, 5, 4), std::invalid_argument);
    EXPECT_THROW(busiest_window(m, 0, 10, 0), std::invalid_argument);
    EXPECT_THROW(busiest_window(m, 1430, 1438, 4), std::invalid_argument);  // would run past the day
    EXPECT_EQ(busiest_window(m, 1436, 1436, 4).start_minute, 1436u);        // last window that fits
}

TEST(ReplayWindow, CountsOnlyTheStocksBookMessagesPerMinute) {
    constexpr std::uint64_t kMin = 60'000'000'000ULL;
    TempFile f("minutes.itch");
    write_file(f.path, {directory(3, 1, "OTHER"), directory(kLoc, 2, kSym),
                        add(kLoc, 10 * kMin + 5, 1, 'B', 100, kSym, P1000),
                        add(3, 10 * kMin + 6, 50, 'B', 100, "OTHER", P1000),      // another stock
                        executed(kLoc, 10 * kMin + 7, 1, 10),
                        trade(kLoc, 10 * kMin + 8, 'B', 10, kSym, P1000),          // not a book message
                        cancel(kLoc, 11 * kMin, 1, 10),
                        del(kLoc, 11 * kMin + 1, 1)});
    const auto c = book_messages_per_minute(f.path, kSym);
    ASSERT_EQ(c.size(), 1440u);
    EXPECT_EQ(c[10], 2u);
    EXPECT_EQ(c[11], 2u);
    EXPECT_EQ(std::count(c.begin(), c.end(), 0u), 1440 - 2);
    EXPECT_THROW(book_messages_per_minute(f.path, "NOPE"), std::runtime_error);
}

// ---- Frames, queue position and fills -----------------------------------------------------------------

TEST(ReplayFrames, QueuePositionFallsAsOrdersAheadTradeAndTheFillAppearsOnTime) {
    TempFile f("day.itch");
    write_file(f.path, queue_day());
    const ReplayData d = export_replay(f.path, spec_for(100, 10'000, {place_at(150, Side::buy, P1000, 100)}));
    ASSERT_EQ(d.tracks.size(), 2u);

    // t = 200: the order (id 1) is resting behind 500 shares.
    const ReplayFrame* a = frame_at(d, 200);
    ASSERT_NE(a, nullptr);
    ASSERT_EQ(a->orders[0].size(), 1u);
    EXPECT_EQ(a->orders[0][0], (ReplayOrder{1, Side::buy, static_cast<Price>(P1000), 100, 500}));
    // After 200 and then 300 shares ahead of us trade, ahead = 300 then 0.
    EXPECT_EQ(frame_at(d, 300)->orders[0][0].ahead, 300u);
    EXPECT_EQ(frame_at(d, 400)->orders[0][0].ahead, 0u);
    // A real order behind us adds to the level but not to `ahead`.
    EXPECT_EQ(frame_at(d, 500)->orders[0][0].ahead, 0u);
    EXPECT_EQ(frame_at(d, 500)->bids.front().shares, 40u);
    // It trades at 600: we are filled for 40 and keep 60 open.
    EXPECT_EQ(frame_at(d, 600)->orders[0][0].open, 60u);
    ASSERT_EQ(d.tracks[0].fills.size(), 1u);
    EXPECT_EQ(d.tracks[0].fills[0].ts, 600u);
    EXPECT_EQ(d.tracks[0].fills[0].qty, 40u);
    EXPECT_EQ(d.tracks[0].fills[0].price, static_cast<Price>(P1000));
    EXPECT_EQ(d.tracks[0].fills[0].liquidity, Liquidity::maker);
    EXPECT_EQ(d.tracks[0].fills[0].trigger, 'E');
}

TEST(ReplayFrames, NaiveTrackFillsEverythingAtTheFirstTouchLongBeforeQueueAware) {
    TempFile f("day.itch");
    write_file(f.path, queue_day());
    const ReplayData d = export_replay(f.path, spec_for(100, 10'000, {place_at(150, Side::buy, P1000, 100)}));
    // "Filled on touch": the first print at 10.00 (t = 300) fills all 100 shares.
    ASSERT_EQ(d.tracks[1].fills.size(), 1u);
    EXPECT_EQ(d.tracks[1].fills[0].ts, 300u);
    EXPECT_EQ(d.tracks[1].fills[0].qty, 100u);
    EXPECT_TRUE(frame_at(d, 300)->orders[1].empty()) << "the naive order is gone after its fill";
    EXPECT_FALSE(frame_at(d, 300)->orders[0].empty()) << "the queue-aware order is still waiting";
    EXPECT_GT(d.tracks[1].stats.filled_shares, d.tracks[0].stats.filled_shares);
    EXPECT_EQ(d.book_mismatches, 0u) << "the real book is the same in both tracks";
}

TEST(ReplayFrames, OpeningFrameHoldsOnlyMessagesBeforeTheWindowAndAMessageAtTheStartIsInside) {
    TempFile f("day.itch");
    std::vector<Bytes> m = prologue();
    m.push_back(add(kLoc, 10, 1, 'B', 200, kSym, P1000));
    m.push_back(add(kLoc, 100, 2, 'B', 77, kSym, P999));   // exactly at the start: inside the window
    m.push_back(add(kLoc, 150, 3, 'S', 30, kSym, P1001));
    m.push_back(add(kLoc, 1000, 4, 'S', 99, kSym, P1005));  // exactly at the end: outside (half-open window)
    write_file(f.path, m);
    const ReplayData d = export_replay(f.path, spec_for(100, 1000, {}));
    ASSERT_GE(d.frames.size(), 3u);
    EXPECT_EQ(d.frames[0].event.type, 'O');
    EXPECT_EQ(d.frames[0].ts, 100u);
    EXPECT_EQ(d.frames[0].bids, (std::vector<ReplayLevel>{{static_cast<Price>(P1000), 200}}))
        << "the opening frame must not contain the message stamped at the start";
    EXPECT_TRUE(d.frames[0].asks.empty());
    EXPECT_EQ(d.window_messages, 2u) << "the messages at t=100 and t=150; t=1000 is outside";
    EXPECT_EQ(frame_at(d, 100)->bids.size(), 2u);
    EXPECT_EQ(frame_at(d, 1000), nullptr);
    for (const ReplayFrame& fr : d.frames) EXPECT_NE(fr.asks.size() ? fr.asks.back().price : 0, static_cast<Price>(P1005));
}

TEST(ReplayFrames, InvisibleMessagesAreCountedButNotKeptAndTheTapeAlwaysIs) {
    TempFile f("day.itch");
    std::vector<Bytes> m = prologue();
    // Eight bid levels 10.00 .. 9.93; the top six are 10.00 .. 9.95.
    for (int i = 0; i < 8; ++i) m.push_back(add(kLoc, 10 + i, 1 + i, 'B', 100, kSym, P1000 - 100 * i));
    m.push_back(add(kLoc, 500, 20, 'S', 100, kSym, P1005));
    m.push_back(add(kLoc, 600, 21, 'B', 10, kSym, P1000 - 100 * 9));   // 9 ticks away: not in the top six
    m.push_back(trade(kLoc, 700, 'B', 50, kSym, P1000));                // hidden trade: book unchanged
    m.push_back(cross(kLoc, 800, 1000, kSym, P1000, 'C'));
    write_file(f.path, m);
    const ReplayData d = export_replay(f.path, spec_for(400, 10'000, {}));
    EXPECT_EQ(d.window_messages, 4u);
    EXPECT_EQ(frame_at(d, 600), nullptr) << "nothing visible changed";
    ASSERT_NE(frame_at(d, 700), nullptr);
    EXPECT_EQ(frame_at(d, 700)->event.type, 'P');
    EXPECT_EQ(frame_at(d, 700)->event.shares, 50u);
    ASSERT_NE(frame_at(d, 800), nullptr);
    EXPECT_EQ(frame_at(d, 800)->event.type, 'Q');
    EXPECT_EQ(frame_at(d, 800)->event.flag, 'C');
    ASSERT_NE(frame_at(d, 500), nullptr);
    EXPECT_EQ(frame_at(d, 500)->bids.size(), kReplayLevels);
}

TEST(ReplayFrames, ExecutionEventCarriesTheOrdersSideAndPrice) {
    TempFile f("day.itch");
    write_file(f.path, queue_day());
    const ReplayData d = export_replay(f.path, spec_for(100, 10'000, {}));
    const ReplayFrame* e = frame_at(d, 300);
    ASSERT_NE(e, nullptr);
    EXPECT_EQ(e->event.type, 'E');
    EXPECT_EQ(e->event.side, Side::buy);
    EXPECT_EQ(e->event.price, static_cast<Price>(P1000));
    EXPECT_EQ(e->event.shares, 200u);
}

// ---- Checks on the export ---------------------------------------------------------------------------------

TEST(ReplayVerify, EveryFrameMatchesTheReferenceEngineAndSharedTimestampsAreSkipped) {
    TempFile f("day.itch");
    std::vector<Bytes> m = queue_day();
    m.insert(m.begin() + 6, add(kLoc, 200, 8, 'S', 10, kSym, P1005));  // second message at t = 200
    write_file(f.path, m);
    const ReplayData d = export_replay(f.path, spec_for(100, 10'000, {place_at(150, Side::buy, P1000, 100)}));
    const ReplayVerification v = verify_replay(f.path, d);
    EXPECT_EQ(v.mismatched, 0u);
    EXPECT_GE(v.checked, 6u);
    EXPECT_GE(v.skipped, 1u) << "the first message at t=200 shares its timestamp";
    // Corrupt one frame: the verifier must notice.
    ReplayData bad = d;
    for (ReplayFrame& fr : bad.frames)
        if (fr.event.type == 'E' && !fr.ts_shared && !fr.bids.empty()) {
            fr.bids.front().shares += 1;
            break;
        }
    EXPECT_EQ(verify_replay(f.path, bad).mismatched, 1u);
}

TEST(ReplayVerify, FrameTimesNeverGoBackwardsAndBooksNeverCrossInTheFrames) {
    TempFile f("day.itch");
    write_file(f.path, queue_day());
    const ReplayData d = export_replay(f.path, spec_for(100, 10'000, {place_at(150, Side::buy, P1000, 100)}));
    for (std::size_t i = 1; i < d.frames.size(); ++i) EXPECT_GE(d.frames[i].ts, d.frames[i - 1].ts);
    for (const ReplayFrame& fr : d.frames) {
        if (!fr.bids.empty() && !fr.asks.empty()) EXPECT_LT(fr.bids.front().price, fr.asks.front().price);
        EXPECT_LE(fr.bids.size(), kReplayLevels);
    }
    EXPECT_EQ(d.tracks[0].stats.ahead_underflow, 0u);
    EXPECT_EQ(d.tracks[0].stats.lookahead_violations, 0u);
}

TEST(ReplayVerify, ChangingMessagesAfterAFrameDoesNotChangeThatFrame) {
    // No future data: alter everything after t = 400 and compare the frames up to 400.
    std::vector<Bytes> a = queue_day();
    std::vector<Bytes> b = queue_day();
    b[9] = add(kLoc, 500, 6, 'B', 999, kSym, P1000);  // a different message at t = 500
    b[10] = executed(kLoc, 600, 6, 7);
    TempFile fa("a.itch"), fb("b.itch");
    write_file(fa.path, a);
    write_file(fb.path, b);
    const auto spec = spec_for(100, 10'000, {place_at(150, Side::buy, P1000, 100)});
    const ReplayData da = export_replay(fa.path, spec), db = export_replay(fb.path, spec);
    std::size_t same = 0;
    for (const ReplayFrame& fa_ : da.frames) {
        if (fa_.ts > 400) break;
        const ReplayFrame* other = nullptr;
        for (const ReplayFrame& fb_ : db.frames)
            if (fb_.ts == fa_.ts && fb_.event.type == fa_.event.type) other = &fb_;
        ASSERT_NE(other, nullptr);
        EXPECT_EQ(fa_.bids, other->bids);
        EXPECT_EQ(fa_.asks, other->asks);
        EXPECT_EQ(fa_.orders, other->orders);
        ++same;
    }
    EXPECT_GE(same, 4u);
    EXPECT_NE(frame_at(da, 500)->bids, frame_at(db, 500)->bids) << "the altered future does show up in its own frames";
}

TEST(ReplayVerify, SpecErrorsAreRejected) {
    TempFile f("day.itch");
    write_file(f.path, queue_day());
    ReplaySpec s = spec_for(100, 100, {});
    EXPECT_THROW(export_replay(f.path, s), std::invalid_argument);   // empty window
    s = spec_for(100, 200, {});
    s.tracks.clear();
    EXPECT_THROW(export_replay(f.path, s), std::invalid_argument);   // no tracks
    s = spec_for(100, 200, {});
    s.make_strategy = nullptr;
    EXPECT_THROW(export_replay(f.path, s), std::invalid_argument);   // no strategy
}

// ---- The data file ---------------------------------------------------------------------------------------------------------

TEST(ReplayJs, WritesIntegersOnlyAndLeavesUnchangedLevelsOutAsNull) {
    TempFile f("day.itch");
    write_file(f.path, queue_day());
    const ReplayData d = export_replay(f.path, spec_for(100, 10'000, {place_at(150, Side::buy, P1000, 100)}));
    const std::string js = replay_to_js(d, "TICKFORGE_REPLAY");
    EXPECT_EQ(js.rfind("window.TICKFORGE_REPLAY = {", 0), 0u);
    EXPECT_EQ(js.substr(js.size() - 4), "\n};\n");
    EXPECT_EQ(std::count(js.begin(), js.end(), '['), std::count(js.begin(), js.end(), ']'));
    EXPECT_EQ(std::count(js.begin(), js.end(), '{'), std::count(js.begin(), js.end(), '}'));
    EXPECT_NE(js.find("\"start_ns\":100,"), std::string::npos);
    EXPECT_NE(js.find("\"fills\":["), std::string::npos);
    EXPECT_NE(js.find("null"), std::string::npos) << "an unchanged ask side is written as null";
    EXPECT_EQ(js.find('.'), js.find("window.TICKFORGE_REPLAY") + 6) << "no decimal numbers: the only '.' is in `window.`";
    // The queue-aware fill: [track 0, time 500 after the start, id 1, buy, price, 40 shares, "E", maker, fee].
    EXPECT_NE(js.find("[0,500,1,0,100000,40,\"E\",0,-"), std::string::npos);
}

// ---- Real day (skipped when data/ is missing) -------------------------------------------------------------

TEST(ReplayRealDay, ColbWindowIsConsistentWithTheReferenceEngine) {
    const std::string path = data_file("01302019_AAPL_MSFT_INTC_COLB.tfc");
    if (path.empty()) GTEST_SKIP() << "needs data/01302019_AAPL_MSFT_INTC_COLB.tfc (not in git or CI; see data/README.md)";
    constexpr std::uint64_t kMin = 60'000'000'000ULL;
    ReplaySpec s;
    s.symbol = "COLB";
    s.date = "2019-01-30";
    s.start_ns = (11 * 60) * kMin;
    s.end_ns = s.start_ns + 4 * kMin;
    s.order_latency_ns = 100'000;
    s.tracks = {{"queue_aware", FillModel::queue_aware}, {"naive", FillModel::naive_touch}};
    s.make_strategy = [] { return std::make_unique<JoinBestQuoter>(100, 500); };
    const ReplayData d = export_replay(path, s);
    EXPECT_GT(d.frames.size(), 10u);
    const ReplayVerification v = verify_replay(path, d);
    EXPECT_EQ(v.mismatched, 0u);
    EXPECT_GT(v.checked, 10u);
    EXPECT_EQ(d.book_mismatches, 0u);
    for (const ReplayTrack& t : d.tracks) {
        EXPECT_EQ(t.stats.ahead_underflow, 0u);
        EXPECT_EQ(t.stats.lookahead_violations, 0u);
        EXPECT_EQ(t.fills.size(), t.stats.fills);
    }
}
