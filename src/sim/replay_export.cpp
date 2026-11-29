#include "tickforge/sim/replay_export.hpp"

#include <algorithm>
#include <cstdio>
#include <map>
#include <sstream>
#include <stdexcept>
#include <unordered_map>

#include "tickforge/book/itch_replay.hpp"
#include "tickforge/book/top_levels.hpp"
#include "tickforge/io/byte_source.hpp"
#include "tickforge/itch/compact_file.hpp"
#include "tickforge/itch/decode.hpp"
#include "tickforge/itch/stream.hpp"

namespace tickforge::sim {

namespace {

std::unique_ptr<io::ByteSource> open_input(const std::string& path) {
    if (path.size() > 4 && path.compare(path.size() - 4, 4, ".tfc") == 0)
        return std::make_unique<itch::CompactReader>(path);
    return io::open_byte_source(path);
}

constexpr std::uint64_t kNsPerMinute = 60'000'000'000ULL;

// ---- The recorder ----------------------------------------------------------------------

class Recorder : public itch::NullHandler {
public:
    explicit Recorder(const ReplaySpec& spec) : spec_(spec) {
        if (spec.tracks.empty()) throw std::invalid_argument("replay export needs at least one track");
        if (!spec.make_strategy) throw std::invalid_argument("replay export needs a strategy factory");
        if (spec.end_ns <= spec.start_ns) throw std::invalid_argument("replay window is empty");
        for (const ReplayTrackSpec& t : spec.tracks) {
            auto tr = std::make_unique<Track>();
            tr->name = t.name;
            tr->strategy = spec.make_strategy();
            SimConfig cfg;
            cfg.symbol = spec.symbol;
            cfg.model = t.model;
            cfg.order_latency_ns = spec.order_latency_ns;
            cfg.market_data_latency_ns = spec.market_data_latency_ns;
            cfg.start_ns = spec.start_ns;
            cfg.end_ns = spec.end_ns;
            tr->sim = std::make_unique<Simulator>(cfg, *tr->strategy);
            tracks_.push_back(std::move(tr));
        }
        data_.symbol = spec.symbol;
        data_.date = spec.date;
        data_.start_ns = spec.start_ns;
        data_.end_ns = spec.end_ns;
        data_.order_latency_ns = spec.order_latency_ns;
        data_.market_data_latency_ns = spec.market_data_latency_ns;
    }

    // ---- ITCH handler: every message goes to every track; the stock's book
    // messages inside the window are also recorded.
    template <typename M>
    void on(const M& m) {
        forward(m);
    }

    void on(const itch::StockDirectory& m) {
        forward(m);
        const SimResult& r = tracks_.front()->sim->result();
        if (!found_ && r.symbol_found) {
            found_ = true;
            locate_ = r.locate;
        }
    }
    void on(const itch::AddOrder& m) {
        handle(m, {'A', book::side_from_itch(m.side), static_cast<Price>(m.price), m.shares, 0});
    }
    void on(const itch::AddOrderMpid& m) {
        handle(m, {'F', book::side_from_itch(m.side), static_cast<Price>(m.price), m.shares, 0});
    }
    void on(const itch::OrderExecuted& m) {
        ReplayEvent ev{'E', Side::buy, 0, m.executed_shares, 0};
        describe(m.header, m.order_reference_number, ev);
        handle(m, ev);
    }
    void on(const itch::OrderExecutedWithPrice& m) {
        ReplayEvent ev{'C', Side::buy, static_cast<Price>(m.execution_price), m.executed_shares, m.printable};
        describe(m.header, m.order_reference_number, ev, /*keep_price=*/true);
        handle(m, ev);
    }
    void on(const itch::OrderCancel& m) {
        ReplayEvent ev{'X', Side::buy, 0, m.cancelled_shares, 0};
        describe(m.header, m.order_reference_number, ev);
        handle(m, ev);
    }
    void on(const itch::OrderDelete& m) {
        ReplayEvent ev{'D', Side::buy, 0, 0, 0};
        if (recording(m.header)) {
            if (const auto o = tracks_.front()->sim->exchange_book().find(m.order_reference_number)) {
                ev.side = o->side;
                ev.price = o->price;
                ev.shares = o->qty;
            }
        }
        handle(m, ev);
    }
    void on(const itch::OrderReplace& m) {
        ReplayEvent ev{'U', Side::buy, static_cast<Price>(m.price), m.shares, 0};
        describe(m.header, m.original_order_reference_number, ev, /*keep_price=*/true);
        handle(m, ev);
    }
    void on(const itch::Trade& m) {
        handle(m, {'P', book::side_from_itch(m.side), static_cast<Price>(m.price), m.shares, 0});
    }
    void on(const itch::CrossTrade& m) {
        const std::uint64_t sh = m.shares;
        handle(m, {'Q', Side::buy, static_cast<Price>(m.cross_price), sh, m.cross_type});
    }

    ReplayData finish() {
        for (auto& t : tracks_) t->sim->finish();
        for (auto& t : tracks_) {
            const SimResult& r = t->sim->result();
            ReplayTrack out;
            out.name = t->name;
            out.model = t->sim->config().model;
            out.stats = r.stats;
            out.final_cash = r.final_cash;
            out.final_inventory = r.final_inventory;
            out.final_mtm = r.final_mtm;
            for (const FillRecord& f : r.fills) {
                out.fills.push_back({f.report.exchange_ts, f.report.id, f.report.side, f.report.price, f.report.qty,
                                     f.trigger, f.report.liquidity, f.report.fee});
            }
            data_.tracks.push_back(std::move(out));
        }
        return std::move(data_);
    }

private:
    struct Track {
        std::string name;
        std::unique_ptr<Strategy> strategy;
        std::unique_ptr<Simulator> sim;
        std::size_t scanned = 0;                                         // decisions already read
        std::unordered_map<ShadowId, std::pair<Side, Price>> info;       // what each order was sent as
        std::vector<ShadowId> live;                                      // ids not yet in a final state
    };

    template <typename M>
    void forward(const M& m) {
        for (auto& t : tracks_) t->sim->on(m);
    }

    bool recording(const itch::Header& h) const noexcept {
        return found_ && h.stock_locate == locate_ && h.timestamp_ns >= spec_.start_ns &&
               h.timestamp_ns < spec_.end_ns;
    }

    // The order a message refers to, as it stands just before the message is applied.
    void describe(const itch::Header& h, OrderId ref, ReplayEvent& ev, bool keep_price = false) {
        if (!recording(h)) return;
        if (const auto o = tracks_.front()->sim->exchange_book().find(ref)) {
            ev.side = o->side;
            if (!keep_price) ev.price = o->price;
        }
    }

    template <typename M>
    void handle(const M& m, const ReplayEvent& ev) {
        const bool rec = recording(m.header);
        if (rec) open_if_needed();
        forward(m);
        if (rec) record(m.header.timestamp_ns, ev);
    }

    void snapshot_book(const Simulator& sim, std::vector<ReplayLevel>& bids, std::vector<ReplayLevel>& asks) const {
        book::LevelView v[kReplayLevels];
        bids.clear();
        asks.clear();
        std::size_t n = sim.exchange_book().depth(Side::buy, v, kReplayLevels);
        for (std::size_t i = 0; i < n; ++i) bids.push_back({v[i].price, v[i].shares});
        n = sim.exchange_book().depth(Side::sell, v, kReplayLevels);
        for (std::size_t i = 0; i < n; ++i) asks.push_back({v[i].price, v[i].shares});
    }

    std::vector<ReplayOrder> snapshot_orders(Track& t) {
        const SimResult& r = t.sim->result();
        for (; t.scanned < r.decisions.size(); ++t.scanned) {
            const Decision& d = r.decisions[t.scanned];
            if (d.kind == DecisionKind::place) {
                t.info[d.id] = {d.side, d.price};
                t.live.push_back(d.id);
            } else if (d.kind == DecisionKind::replace) {
                t.info[d.new_id] = {d.side, d.price};
                t.live.push_back(d.new_id);
            }
        }
        std::vector<ReplayOrder> out;
        std::vector<ShadowId> still;
        for (ShadowId id : t.live) {
            switch (t.sim->exchange_status(id)) {
                case OrderStatus::active: {
                    const auto ahead = t.sim->ahead_of(id);
                    const auto& si = t.info[id];
                    out.push_back({id, si.first, si.second, t.sim->exchange_open(id), ahead.value_or(0)});
                    still.push_back(id);
                    break;
                }
                case OrderStatus::pending: still.push_back(id); break;
                default: break;  // filled, cancelled, rejected, replaced: gone for good
            }
        }
        t.live.swap(still);
        std::sort(out.begin(), out.end(), [](const ReplayOrder& a, const ReplayOrder& b) { return a.id < b.id; });
        return out;
    }

    void open_if_needed() {
        if (opened_) return;
        opened_ = true;
        ReplayFrame f;
        f.ts = spec_.start_ns;
        f.event = ReplayEvent{};  // type 'O'
        snapshot_book(*tracks_.front()->sim, f.bids, f.asks);
        for (auto& t : tracks_) f.orders.push_back(snapshot_orders(*t));
        data_.frames.push_back(std::move(f));
    }

    void record(std::uint64_t ts, const ReplayEvent& ev) {
        ++data_.window_messages;
        ReplayFrame f;
        f.ts = ts;
        f.event = ev;
        snapshot_book(*tracks_.front()->sim, f.bids, f.asks);
        std::vector<ReplayLevel> b2, a2;
        for (std::size_t i = 1; i < tracks_.size(); ++i) {
            snapshot_book(*tracks_[i]->sim, b2, a2);
            if (b2 != f.bids || a2 != f.asks) ++data_.book_mismatches;
        }
        for (auto& t : tracks_) f.orders.push_back(snapshot_orders(*t));

        ReplayFrame& last = data_.frames.back();
        if (last.ts == ts) last.ts_shared = true;  // the previous frame is no longer "after the last message at its time"
        const bool tape = ev.type == 'E' || ev.type == 'C' || ev.type == 'P' || ev.type == 'Q';
        if (tape || f.bids != last.bids || f.asks != last.asks || f.orders != last.orders)
            data_.frames.push_back(std::move(f));
    }

    ReplaySpec spec_;
    std::vector<std::unique_ptr<Track>> tracks_;
    ReplayData data_;
    bool found_ = false;
    bool opened_ = false;
    std::uint16_t locate_ = 0;
};

// Counts the stock's book messages per minute.
struct MinuteCounter : itch::NullHandler {
    explicit MinuteCounter(std::string_view s) : symbol(s) {}
    std::string symbol;
    bool found = false;
    std::uint16_t locate = 0;
    std::vector<std::uint64_t> counts = std::vector<std::uint64_t>(1440, 0);

    template <typename M>
    void on(const M&) noexcept {}
    void on(const itch::StockDirectory& m) {
        if (!found && m.stock.view() == symbol) {
            found = true;
            locate = m.header.stock_locate;
        }
    }
    void count(const itch::Header& h) {
        if (!found || h.stock_locate != locate) return;
        const std::uint64_t minute = h.timestamp_ns / kNsPerMinute;
        if (minute < counts.size()) ++counts[minute];
    }
    void on(const itch::AddOrder& m) { count(m.header); }
    void on(const itch::AddOrderMpid& m) { count(m.header); }
    void on(const itch::OrderExecuted& m) { count(m.header); }
    void on(const itch::OrderExecutedWithPrice& m) { count(m.header); }
    void on(const itch::OrderCancel& m) { count(m.header); }
    void on(const itch::OrderDelete& m) { count(m.header); }
    void on(const itch::OrderReplace& m) { count(m.header); }
};

std::string json_string(const std::string& s) {
    std::string out = "\"";
    for (char c : s) {
        if (c == '"' || c == '\\') out += '\\';
        if (static_cast<unsigned char>(c) < 0x20) continue;
        out += c;
    }
    return out + "\"";
}

std::string flag_string(char c) {
    if (c == 0) return "\"\"";
    return json_string(std::string(1, c));
}

void write_levels(std::ostringstream& o, const std::vector<ReplayLevel>& v) {
    o << '[';
    for (std::size_t i = 0; i < v.size(); ++i) o << (i ? "," : "") << v[i].price << ',' << v[i].shares;
    o << ']';
}

void write_orders(std::ostringstream& o, const std::vector<std::vector<ReplayOrder>>& per_track) {
    o << '[';
    for (std::size_t t = 0; t < per_track.size(); ++t) {
        o << (t ? "," : "") << '[';
        const auto& v = per_track[t];
        for (std::size_t i = 0; i < v.size(); ++i) {
            o << (i ? "," : "") << '[' << v[i].id << ',' << (v[i].side == Side::buy ? 0 : 1) << ',' << v[i].price << ','
              << v[i].open << ',' << v[i].ahead << ']';
        }
        o << ']';
    }
    o << ']';
}

}  // namespace

// ---- Public functions ------------------------------------------------------------------------

ReplayData export_replay(const std::string& path, const ReplaySpec& spec) {
    Recorder rec(spec);
    auto src = open_input(path);
    itch::parse_stream(*src, rec);
    return rec.finish();
}

std::vector<std::uint64_t> book_messages_per_minute(const std::string& path, std::string_view symbol) {
    MinuteCounter c(symbol);
    auto src = open_input(path);
    itch::parse_stream(*src, c);
    if (!c.found) throw std::runtime_error("symbol " + std::string(symbol) + " is not in the stock directory of " + path);
    return c.counts;
}

BusyWindow busiest_window(const std::vector<std::uint64_t>& per_minute, std::uint64_t first_start_minute,
                          std::uint64_t last_start_minute, std::uint64_t length_minutes) {
    if (length_minutes == 0 || first_start_minute > last_start_minute ||
        last_start_minute + length_minutes > per_minute.size())
        throw std::invalid_argument("busiest_window: empty or out-of-range search");
    BusyWindow best;
    bool have = false;
    for (std::uint64_t s = first_start_minute; s <= last_start_minute; ++s) {
        std::uint64_t sum = 0;
        for (std::uint64_t k = 0; k < length_minutes; ++k) sum += per_minute[s + k];
        ++best.candidates;
        if (!have || sum > best.messages) {  // strictly greater: ties keep the earliest start
            best.start_minute = s;
            best.messages = sum;
            have = true;
        }
    }
    return best;
}

ReplayVerification verify_replay(const std::string& path, const ReplayData& data) {
    ReplayVerification v;
    std::vector<std::uint64_t> times;
    std::vector<std::size_t> which;
    for (std::size_t i = 0; i < data.frames.size(); ++i) {
        const ReplayFrame& f = data.frames[i];
        if (f.event.type == 'O') {  // the book before the window: nothing at or after the start
            times.push_back(f.ts);
            which.push_back(i);
        } else if (f.ts_shared) {
            ++v.skipped;
        } else {
            times.push_back(f.ts + 1);  // everything stamped <= f.ts
            which.push_back(i);
        }
    }
    if (times.empty()) return v;
    const auto ref = book::top_levels_at(path, data.symbol, times, kReplayLevels, book::Engine::reference);
    for (std::size_t k = 0; k < which.size(); ++k) {
        const ReplayFrame& f = data.frames[which[k]];
        std::vector<ReplayLevel> bids, asks;
        for (const auto& l : ref[k].bids) bids.push_back({l.price, l.shares});
        for (const auto& l : ref[k].asks) asks.push_back({l.price, l.shares});
        ++v.checked;
        if (bids != f.bids || asks != f.asks) ++v.mismatched;
    }
    return v;
}

std::string replay_to_js(const ReplayData& d, const std::string& variable) {
    std::ostringstream o;
    o << "window." << variable << " = {\n\"meta\":{";
    o << "\"symbol\":" << json_string(d.symbol) << ",\"date\":" << json_string(d.date) << ",\"start_ns\":" << d.start_ns
      << ",\"end_ns\":" << d.end_ns << ",\"order_latency_ns\":" << d.order_latency_ns
      << ",\"market_data_latency_ns\":" << d.market_data_latency_ns << ",\"price_ticks_per_dollar\":10000"
      << ",\"levels\":" << kReplayLevels << ",\"window_messages\":" << d.window_messages
      << ",\"frames\":" << d.frames.size() << ",\"tracks\":[";
    for (std::size_t i = 0; i < d.tracks.size(); ++i) {
        const ReplayTrack& t = d.tracks[i];
        const std::uint64_t anomalies = t.stats.anomaly_exec_with_ahead + t.stats.anomaly_cross_add_with_ahead;
        o << (i ? "," : "") << "{\"name\":" << json_string(t.name) << ",\"model\":"
          << json_string(t.model == FillModel::queue_aware ? "queue_aware" : "naive") << ",\"orders_sent\":"
          << t.stats.orders_sent << ",\"accepted\":" << t.stats.accepted << ",\"fills\":" << t.stats.fills
          << ",\"filled_shares\":" << t.stats.filled_shares << ",\"placed_shares\":" << t.stats.placed_shares
          << ",\"final_inventory\":" << t.final_inventory << ",\"final_cash_micros\":" << t.final_cash
          << ",\"final_mtm_micros\":" << t.final_mtm << ",\"rebates_micros\":" << t.stats.rebates
          << ",\"fees_paid_micros\":" << t.stats.fees_paid << ",\"queue_anomalies\":" << anomalies
          << ",\"ahead_underflows\":" << t.stats.ahead_underflow << ",\"lookahead_violations\":"
          << t.stats.lookahead_violations << "}";
    }
    o << "]},\n\"frames\":[\n";
    const ReplayFrame* prev = nullptr;
    for (std::size_t i = 0; i < d.frames.size(); ++i) {
        const ReplayFrame& f = d.frames[i];
        o << '[' << (f.ts - d.start_ns) << ',' << json_string(std::string(1, f.event.type)) << ','
          << (f.event.side == Side::buy ? 0 : 1) << ',' << f.event.price << ',' << f.event.shares << ','
          << flag_string(f.event.flag) << ',';
        if (!prev || f.bids != prev->bids) write_levels(o, f.bids); else o << "null";
        o << ',';
        if (!prev || f.asks != prev->asks) write_levels(o, f.asks); else o << "null";
        o << ',';
        if (!prev || f.orders != prev->orders) write_orders(o, f.orders); else o << "null";
        o << ']' << (i + 1 < d.frames.size() ? ",\n" : "\n");
        prev = &f;
    }
    o << "],\n\"fills\":[\n";
    bool first = true;
    for (std::size_t t = 0; t < d.tracks.size(); ++t) {
        for (const ReplayFill& f : d.tracks[t].fills) {
            o << (first ? "" : ",\n") << '[' << t << ',' << (f.ts - d.start_ns) << ',' << f.id << ','
              << (f.side == Side::buy ? 0 : 1) << ',' << f.price << ',' << f.qty << ','
              << json_string(std::string(1, f.trigger)) << ',' << (f.liquidity == Liquidity::maker ? 0 : 1) << ','
              << f.fee << ']';
            first = false;
        }
    }
    o << "\n]\n};\n";
    return o.str();
}

}  // namespace tickforge::sim
