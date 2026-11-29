/* Tickforge replay viewer: pure logic, no DOM.
 *
 * Everything here is a plain function of the exported data (docs/data/replay_colb.js),
 * so it can be tested with Node (tests/js/). The page code in app.js only draws.
 *
 * Units: prices are integer ticks of $0.0001, times are integer nanoseconds after the
 * start of the window, money is integer micro-dollars.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TFCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var BUY = 0;
  var SELL = 1;
  var TAPE_TYPES = { E: true, C: true, P: true, Q: true };

  /* Raw export -> frames with every field filled in (the file leaves out a side
   * of the book or the orders when they did not change since the previous frame). */
  function decode(raw) {
    var bids = [];
    var asks = [];
    var orders = [[], []];
    var mid2 = 0; // last two-sided (best bid + best ask), 0 until there is one
    var frames = [];
    var tape = [];
    for (var i = 0; i < raw.frames.length; i++) {
      var r = raw.frames[i];
      if (r[6] !== null) bids = pairs(r[6]);
      if (r[7] !== null) asks = pairs(r[7]);
      if (r[8] !== null) orders = r[8].map(function (t) { return t.map(toOrder); });
      if (bids.length && asks.length) mid2 = bids[0].p + asks[0].p;
      var f = {
        t: r[0], type: r[1], side: r[2], price: r[3], shares: r[4], flag: r[5],
        bids: bids, asks: asks, orders: orders, mid2: mid2
      };
      frames.push(f);
      if (TAPE_TYPES[f.type]) tape.push({ t: f.t, idx: i, type: f.type, side: f.side, price: f.price, shares: f.shares, flag: f.flag });
    }
    var fills = raw.fills.map(function (a) {
      return { track: a[0], t: a[1], id: a[2], side: a[3], price: a[4], qty: a[5], trigger: a[6], taker: a[7] === 1, fee: a[8] };
    });
    return { meta: raw.meta, frames: frames, fills: fills, tape: tape };
  }

  function pairs(flat) {
    var out = [];
    for (var i = 0; i + 1 < flat.length; i += 2) out.push({ p: flat[i], s: flat[i + 1] });
    return out;
  }

  function toOrder(a) {
    return { id: a[0], side: a[1], price: a[2], open: a[3], ahead: a[4] };
  }

  /* Index of the last item whose .t <= t (0 if t is before all of them). */
  function indexAt(items, t) {
    var lo = 0;
    var hi = items.length - 1;
    var ans = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (items[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  /* ---- Formatting ------------------------------------------------------------ */

  function pad(n, w) {
    var s = String(n);
    while (s.length < w) s = '0' + s;
    return s;
  }

  /* Wall-clock time of day for a time `rel` ns after the window start, e.g. "10:01:57.963". */
  function clock(startNs, rel) {
    var ns = startNs + rel;
    var totalSec = Math.floor(ns / 1e9);
    var ms = Math.floor((ns - totalSec * 1e9) / 1e6);
    return pad(Math.floor(totalSec / 3600), 2) + ':' + pad(Math.floor(totalSec / 60) % 60, 2) + ':' + pad(totalSec % 60, 2) + '.' + pad(ms, 3);
  }

  /* "36.62"; four decimals only if the price is not a whole cent. */
  function price(ticks) {
    return ticks % 100 === 0 ? (ticks / 10000).toFixed(2) : (ticks / 10000).toFixed(4);
  }

  function dollars(micros, decimals) {
    var d = decimals === undefined ? 2 : decimals;
    var v = micros / 1e6;
    var s = Math.abs(v).toFixed(d);
    return (v < 0 && Number(s) !== 0 ? '-' : '') + '$' + s;
  }

  function thousands(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /* ---- The ladder ------------------------------------------------------------- */

  /* Rows of the price ladder for one frame and one track, top to bottom: worst ask
   * ... best ask, best bid ... worst bid. Our resting orders are attached to the row
   * at their price. An order priced outside the levels shown (the market moved away
   * from it) is not given a row; it is returned in `away`. */
  function ladderRows(frame, track) {
    var orders = frame.orders[track] || [];
    var rows = [];
    var away = [];
    var asks = frame.asks.map(function (l) { return { side: SELL, price: l.p, shares: l.s, orders: [] }; });
    var bids = frame.bids.map(function (l) { return { side: BUY, price: l.p, shares: l.s, orders: [] }; });
    orders.forEach(function (o) {
      var list = o.side === SELL ? asks : bids;
      var row = null;
      for (var i = 0; i < list.length; i++) if (list[i].price === o.price) row = list[i];
      if (!row) {
        var worst = list.length ? list[list.length - 1].price : null;
        var inside = worst === null || (o.side === SELL ? o.price < worst : o.price > worst);
        if (!inside) { away.push(o); return; }
        row = { side: o.side, price: o.price, shares: 0, orders: [] };
        list.push(row);
        list.sort(function (a, b) { return o.side === SELL ? a.price - b.price : b.price - a.price; });
      }
      row.orders.push(o);
    });
    for (var a = asks.length - 1; a >= 0; a--) rows.push(asks[a]);
    for (var b = 0; b < bids.length; b++) rows.push(bids[b]);
    return { rows: rows, away: away };
  }

  /* How a level splits around our order: real shares in front, ours, real shares behind.
   * With several of our orders at one price the front count is the smallest `ahead`. */
  function queueSplit(row) {
    if (!row.orders.length) return null;
    var ours = 0;
    var ahead = Infinity;
    row.orders.forEach(function (o) { ours += o.open; ahead = Math.min(ahead, o.ahead); });
    ahead = Math.min(ahead, row.shares);
    return { ahead: ahead, ours: ours, behind: Math.max(0, row.shares - ahead) };
  }

  /* Largest bar the ladder has to draw (level plus our order), with a floor so a tiny
   * book is not stretched to fill the whole width. */
  function barScale(rows, floor) {
    var m = floor || 0;
    rows.forEach(function (r) {
      var ours = r.orders.reduce(function (s, o) { return s + o.open; }, 0);
      m = Math.max(m, r.shares + ours);
    });
    return m;
  }

  /* ---- Tape, fills, account -------------------------------------------------------- */

  /* The last `n` prints at or before time t, newest first. */
  function tapeBefore(tape, t, n) {
    var out = [];
    if (!tape.length || tape[0].t > t) return out;
    for (var i = indexAt(tape, t); i >= 0 && out.length < n; i--) out.push(tape[i]);
    return out;
  }

  function fillsOf(fills, track) {
    return fills.filter(function (f) { return f.track === track; });
  }

  /* Cash, inventory and mark-to-market of one track at time t, from its fills only.
   * Mark-to-market uses the midpoint of the frame at t (the last two-sided one). */
  function account(fills, track, t, mid2) {
    var cash = 0;
    var inv = 0;
    var shares = 0;
    var count = 0;
    var fees = 0;
    fills.forEach(function (f) {
      if (f.track !== track || f.t > t) return;
      var sign = f.side === BUY ? 1 : -1;
      cash -= sign * f.price * f.qty * 100; // one tick ($0.0001) = 100 micro-dollars
      cash -= f.fee;
      fees += f.fee;
      inv += sign * f.qty;
      shares += f.qty;
      count++;
    });
    return { cash: cash, inventory: inv, fills: count, shares: shares, fees: fees, mtm: cash + inv * mid2 * 50 };
  }

  /* The time of the next (dir = 1) or previous (dir = -1) fill of a track relative to t, or null. */
  function neighbourFill(fills, track, t, dir) {
    var best = null;
    fills.forEach(function (f) {
      if (f.track !== track) return;
      if (dir > 0 && f.t > t && (best === null || f.t < best)) best = f.t;
      if (dir < 0 && f.t < t && (best === null || f.t > best)) best = f.t;
    });
    return best;
  }

  /* Fills that happened in (from, to], for the "filled" flash while playing. */
  function fillsBetween(fills, track, from, to) {
    return fills.filter(function (f) { return f.track === track && f.t > from && f.t <= to; });
  }

  /* ---- Study facts: every count the results text quotes, computed from study.js ---------- */

  /* Over every run and every naive / queue-aware pair (same strategy, stock and latency):
   * runs with negative net P&L, pairs where the naive fill rate is higher, and pairs where
   * naive minus queue-aware P&L is positive or negative. */
  function modelFacts(runs, invented) {
    var out = { runs: runs.length, netNeg: 0, pairs: 0, naiveRateHigher: 0, inventedPos: 0, inventedNeg: 0 };
    var qa = {};
    runs.forEach(function (r) {
      if (r.pnl_usd < 0) out.netNeg++;
      if (r.model === 'queue_aware') qa[r.strategy + '|' + r.symbol + '|' + r.latency_ns] = r;
    });
    runs.forEach(function (n) {
      if (n.model !== 'naive') return;
      var q = qa[n.strategy + '|' + n.symbol + '|' + n.latency_ns];
      if (!q) return;
      out.pairs++;
      if (n.fill_rate > q.fill_rate) out.naiveRateHigher++;
    });
    invented.forEach(function (i) {
      if (i.invented_profit_usd > 0) out.inventedPos++;
      else if (i.invented_profit_usd < 0) out.inventedNeg++;
    });
    return out;
  }

  /* Queue-aware runs, latency 0 against latency `toLat`, one pair per strategy and stock. */
  function latencyFacts(runs, toLat) {
    var out = { pairs: 0, rateUp: 0, filledDown: 0, acceptedDown: 0, crossUp: 0, execDown: 0, perShareDown: 0, perShareExceptions: [] };
    var by = {};
    runs.forEach(function (r) { if (r.model === 'queue_aware') by[r.strategy + '|' + r.symbol + '|' + r.latency_ns] = r; });
    runs.forEach(function (a) {
      if (a.model !== 'queue_aware' || a.latency_ns !== 0) return;
      var b = by[a.strategy + '|' + a.symbol + '|' + toLat];
      if (!b) return;
      out.pairs++;
      if (b.fill_rate > a.fill_rate) out.rateUp++;
      if (b.filled_shares < a.filled_shares) out.filledDown++;
      if (b.accepted_shares < a.accepted_shares) out.acceptedDown++;
      if (b.fills_by_crossing_add > a.fills_by_crossing_add) out.crossUp++;
      if (b.fills_by_exec < a.fills_by_exec) out.execDown++;
      if (b.pnl_usd / b.filled_shares < a.pnl_usd / a.filled_shares) out.perShareDown++;
      else out.perShareExceptions.push({ strategy: a.strategy, symbol: a.symbol });
    });
    return out;
  }

  /* Horizon-0 split (PROGRESS.md, Rule S): the range of the filling message's share of the
   * horizon-0 markout over the queue-aware latency-0 cells, how many runs had a negative drift
   * from horizon 0 to 1 s, and in how many queue-aware latency-0 cells crossing-add fills moved
   * back toward us afterwards. */
  function splitFacts(split) {
    var out = { cells: 0, minShare: Infinity, maxShare: -Infinity, runs: 0, driftNeg: 0, crossCells: 0, crossBack: 0 };
    split.forEach(function (s) {
      var qa0 = s.model === 'queue_aware' && s.latency_ns === 0;
      if (s.trigger_class === 'all') {
        out.runs++;
        if (s.drift_1s_cents < 0) out.driftNeg++;
        if (qa0) {
          out.cells++;
          out.minShare = Math.min(out.minShare, s.trigger_share);
          out.maxShare = Math.max(out.maxShare, s.trigger_share);
        }
      } else if (s.trigger_class === 'crossing_add' && qa0) {
        out.crossCells++;
        if (s.drift_1s_cents > 0) out.crossBack++;
      }
    });
    return out;
  }

  return {
    BUY: BUY, SELL: SELL,
    decode: decode, indexAt: indexAt, clock: clock, price: price, dollars: dollars, thousands: thousands,
    ladderRows: ladderRows, queueSplit: queueSplit, barScale: barScale,
    tapeBefore: tapeBefore, fillsOf: fillsOf, account: account, neighbourFill: neighbourFill,
    fillsBetween: fillsBetween, modelFacts: modelFacts, latencyFacts: latencyFacts, splitFacts: splitFacts
  };
});
