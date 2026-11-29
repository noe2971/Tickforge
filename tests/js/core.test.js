// Tests for the viewer's pure logic (docs/js/core.js, docs/js/charts.js) on hand-built data,
// and on the committed export (docs/data/replay_colb.js). Run: scripts/test_viewer_js.sh
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const C = require('../../docs/js/core.js');
const K = require('../../docs/js/charts.js');

function loadData(file, variable) {
  const text = fs.readFileSync(path.join(__dirname, '../../docs/data', file), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(text, sandbox);
  return sandbox.window[variable];
}

// A tiny export in the file's format: [t, type, side, price, shares, flag, bids|null, asks|null, orders|null]
function tiny() {
  return {
    meta: { start_ns: 36000000000000, end_ns: 36000000000000 + 1000 },
    frames: [
      [0, 'O', 0, 0, 0, '', [366200, 500, 366100, 40], [366300, 100], [[], []]],
      [100, 'A', 0, 366000, 70, '', [366200, 500, 366100, 40, 366000, 70], null, null],
      [200, 'E', 0, 366200, 200, '', [366200, 300, 366100, 40, 366000, 70], null, [[[1, 0, 366200, 100, 300]], [[2, 0, 366200, 100, 300]]]],
      [300, 'P', 1, 366300, 10, '', null, null, null]
    ],
    fills: [[0, 250, 1, 0, 366200, 40, 'E', 0, -80000], [1, 150, 2, 0, 366200, 100, 'E', 0, -200000]]
  };
}

test('decode carries unchanged sides and orders forward', () => {
  const d = C.decode(tiny());
  assert.equal(d.frames.length, 4);
  assert.deepEqual(d.frames[1].asks, [{ p: 366300, s: 100 }], 'a null side keeps the previous levels');
  assert.equal(d.frames[1].bids.length, 3);
  assert.deepEqual(d.frames[2].orders[0][0], { id: 1, side: 0, price: 366200, open: 100, ahead: 300 });
  assert.deepEqual(d.frames[3].orders, d.frames[2].orders, 'null orders keep the previous ones');
  assert.equal(d.frames[0].mid2, 366200 + 366300);
  assert.equal(d.tape.length, 2);
  assert.equal(d.tape[1].type, 'P');
  assert.equal(d.fills[0].fee, -80000);
});

test('indexAt picks the last frame at or before t, never one after it', () => {
  const d = C.decode(tiny());
  assert.equal(C.indexAt(d.frames, 0), 0);
  assert.equal(C.indexAt(d.frames, 99), 0);
  assert.equal(C.indexAt(d.frames, 100), 1);
  assert.equal(C.indexAt(d.frames, 250), 2);
  assert.equal(C.indexAt(d.frames, 10 ** 9), 3);
  assert.equal(C.indexAt(d.frames, -5), 0);
});

test('formatting: clock, price, dollars, thousands', () => {
  assert.equal(C.clock(36000000000000, 0), '10:00:00.000');
  assert.equal(C.clock(36000000000000, 117963664758), '10:01:57.963');
  assert.equal(C.price(366200), '36.62');
  assert.equal(C.price(366250), '36.6250');
  assert.equal(C.dollars(-5800000, 2), '-$5.80');
  assert.equal(C.dollars(0, 2), '$0.00');
  assert.equal(C.dollars(-4000, 2), '$0.00', 'a rounded-to-zero negative has no minus sign');
  assert.equal(C.thousands(1234567), '1,234,567');
});

test('ladderRows orders asks worst-to-best then bids best-to-worst and attaches our order', () => {
  const d = C.decode(tiny());
  const { rows, away } = C.ladderRows(d.frames[2], 0);
  assert.deepEqual(rows.map(r => r.price), [366300, 366200, 366100, 366000]);
  assert.equal(rows[0].side, C.SELL);
  assert.equal(rows[1].orders.length, 1);
  assert.equal(away.length, 0);
  assert.equal(C.ladderRows(d.frames[2], 1).rows[1].orders[0].id, 2, 'the other track has its own order');
});

test('ladderRows: an order inside the shown range gets its own row; one beyond the shown levels is reported as away', () => {
  const f = { bids: [{ p: 100, s: 10 }, { p: 90, s: 5 }], asks: [{ p: 120, s: 7 }], orders: [[
    { id: 1, side: 0, price: 110, open: 100, ahead: 0 },   // between the bids and the ask: empty level of our own
    { id: 2, side: 0, price: 50, open: 100, ahead: 40 }    // far below the worst bid shown
  ]] };
  const r = C.ladderRows(f, 0);
  assert.deepEqual(r.rows.map(x => x.price), [120, 110, 100, 90]);
  assert.equal(r.rows[1].shares, 0);
  assert.deepEqual(r.away.map(o => o.id), [2]);
});

test('queueSplit divides a level into ahead, ours and behind, and never lets ahead exceed the level', () => {
  assert.equal(C.queueSplit({ shares: 5, orders: [] }), null);
  assert.deepEqual(C.queueSplit({ shares: 640, orders: [{ open: 100, ahead: 500 }] }), { ahead: 500, ours: 100, behind: 140 });
  assert.deepEqual(C.queueSplit({ shares: 30, orders: [{ open: 100, ahead: 500 }] }), { ahead: 30, ours: 100, behind: 0 });
});

test('barScale includes our order and has a floor', () => {
  const rows = [{ shares: 100, orders: [{ open: 100 }] }, { shares: 50, orders: [] }];
  assert.equal(C.barScale(rows, 0), 200);
  assert.equal(C.barScale(rows, 400), 400);
});

test('tapeBefore returns the newest prints first and nothing from the future', () => {
  const d = C.decode(tiny());
  assert.deepEqual(C.tapeBefore(d.tape, 250, 5).map(p => p.type), ['E']);
  assert.deepEqual(C.tapeBefore(d.tape, 300, 5).map(p => p.type), ['P', 'E']);
  assert.deepEqual(C.tapeBefore(d.tape, 150, 5), []);
  assert.equal(C.tapeBefore(d.tape, 300, 1).length, 1);
});

test('account: cash, inventory and mark-to-market from fills, to the micro-dollar', () => {
  const d = C.decode(tiny());
  // Track 0 bought 40 at 36.62 and got a rebate of 80,000 micro-dollars.
  const mid2 = 366200 + 366300;
  const a = C.account(d.fills, 0, 300, mid2);
  assert.equal(a.cash, -40 * 366200 * 100 + 80000);
  assert.equal(a.inventory, 40);
  assert.equal(a.mtm, a.cash + 40 * mid2 * 50);
  assert.equal(C.account(d.fills, 0, 249, mid2).fills, 0, 'a fill after t is not counted');
  assert.equal(C.account(d.fills, 1, 300, mid2).shares, 100);
});

test('neighbourFill finds the next and previous fill of one track only', () => {
  const d = C.decode(tiny());
  assert.equal(C.neighbourFill(d.fills, 0, 0, 1), 250);
  assert.equal(C.neighbourFill(d.fills, 0, 250, 1), null);
  assert.equal(C.neighbourFill(d.fills, 0, 250, -1), null);
  assert.equal(C.neighbourFill(d.fills, 1, 300, -1), 150);
  assert.deepEqual(C.fillsBetween(d.fills, 0, 100, 250).map(f => f.t), [250]);
  assert.deepEqual(C.fillsBetween(d.fills, 0, 250, 300), [], 'the interval is open at its start');
});

test('niceTicks covers the range with round values and includes zero when asked', () => {
  const t = K.niceTicks(-9025.9, 0, 4);
  assert.ok(t[0] <= -9025.9 && t[t.length - 1] >= 0);
  assert.ok(t.includes(0));
  assert.deepEqual(K.niceTicks(0, 40, 4), [0, 10, 20, 30, 40]);
  assert.ok(K.niceTicks(5, 5, 4).length >= 2, 'a flat series still gets an axis');
});

test('lineChart draws one point per value and skips missing ones; barPair draws two bars', () => {
  const svg = K.lineChart({ xLabels: ['a', 'b', 'c'], yFormat: v => String(v), ariaLabel: 'x',
    series: [{ name: 's', cssColor: 'red', values: [1, null, 3] }] });
  assert.equal((svg.match(/<circle/g) || []).length, 2);
  assert.ok(svg.includes('aria-label="x"'));
  const bars = K.barPair({ naive: -10, queue: 5, format: v => String(v), naiveName: 'n', queueName: 'q', ariaLabel: 'b' });
  assert.equal((bars.match(/<rect/g) || []).length, 2);
  assert.equal(K.esc('<a & "b">'), '&lt;a &amp; &quot;b&quot;&gt;');
});

// ---- The committed export --------------------------------------------------------------------------

test('the committed replay: times increase, books never cross, queues are consistent', () => {
  const raw = loadData('replay_colb.js', 'TICKFORGE_REPLAY');
  const d = C.decode(raw);
  assert.equal(d.frames.length, raw.meta.frames);
  for (let i = 1; i < d.frames.length; i++) assert.ok(d.frames[i].t >= d.frames[i - 1].t);
  d.frames.forEach(f => {
    assert.ok(f.bids.length <= raw.meta.levels && f.asks.length <= raw.meta.levels);
    if (f.bids.length && f.asks.length) assert.ok(f.bids[0].p < f.asks[0].p, 'crossed book at t=' + f.t);
    for (let k = 1; k < f.bids.length; k++) assert.ok(f.bids[k].p < f.bids[k - 1].p);
    for (let k = 1; k < f.asks.length; k++) assert.ok(f.asks[k].p > f.asks[k - 1].p);
    f.orders.forEach(list => list.forEach(o => { assert.ok(o.open > 0); assert.ok(o.ahead >= 0); }));
  });
});

test('the committed replay: fills add up to the totals and the mark-to-market ends where the simulator ended', () => {
  const raw = loadData('replay_colb.js', 'TICKFORGE_REPLAY');
  const d = C.decode(raw);
  const last = d.frames[d.frames.length - 1];
  raw.meta.tracks.forEach((tr, idx) => {
    const mine = C.fillsOf(d.fills, idx);
    assert.equal(mine.length, tr.fills);
    assert.equal(mine.reduce((s, f) => s + f.qty, 0), tr.filled_shares);
    const a = C.account(d.fills, idx, last.t, last.mid2);
    assert.equal(a.inventory, tr.final_inventory);
    assert.equal(a.cash, tr.final_cash_micros, 'cash rebuilt from the fills equals the simulator\'s');
    assert.equal(a.mtm, tr.final_mtm_micros, 'mark-to-market rebuilt from the fills equals the simulator\'s');
  });
});

test('the committed replay: every fill has a frame at exactly its time', () => {
  const raw = loadData('replay_colb.js', 'TICKFORGE_REPLAY');
  const d = C.decode(raw);
  d.fills.forEach(f => {
    const i = C.indexAt(d.frames, f.t);
    // a fill is made by a message, so a frame exists at exactly its time
    assert.equal(d.frames[i].t, f.t, 'no frame at the fill time ' + f.t);
    assert.ok(f.qty > 0 && f.price > 0);
  });
});

// ---- Study facts quoted in the results text (computed, never typed in) -------------------

test('latencyFacts compares each queue-aware pair at latency 0 and the given latency', () => {
  const r = (strategy, latency_ns, o) => Object.assign({ strategy, symbol: 'X', model: 'queue_aware', latency_ns }, o);
  const runs = [
    r('a', 0, { fill_rate: 0.1, filled_shares: 100, accepted_shares: 1000, fills_by_crossing_add: 1, fills_by_exec: 9, pnl_usd: 10 }),
    r('a', 5, { fill_rate: 0.2, filled_shares: 80, accepted_shares: 400, fills_by_crossing_add: 4, fills_by_exec: 4, pnl_usd: 4 }),
    r('b', 0, { fill_rate: 0.3, filled_shares: 100, accepted_shares: 300, fills_by_crossing_add: 2, fills_by_exec: 8, pnl_usd: -10 }),
    r('b', 5, { fill_rate: 0.2, filled_shares: 120, accepted_shares: 600, fills_by_crossing_add: 1, fills_by_exec: 9, pnl_usd: 6 }),
    Object.assign(r('a', 5, {}), { model: 'naive', fill_rate: 9 })  // ignored: naive
  ];
  const f = C.latencyFacts(runs, 5);
  assert.deepEqual(
    [f.pairs, f.rateUp, f.filledDown, f.acceptedDown, f.crossUp, f.execDown, f.perShareDown],
    [2, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(f.perShareExceptions, [{ strategy: 'b', symbol: 'X' }]);
});

// The committed study.js is trial 4 (results/mm_study/trial_4/); these are its values.

test('modelFacts counts negative runs, naive-higher fill rates and the sign of naive minus queue-aware', () => {
  const r = (model, latency_ns, fill_rate, pnl_usd) => ({ strategy: 's', symbol: 'X', model, latency_ns, fill_rate, pnl_usd });
  const runs = [r('naive', 0, 0.5, 10), r('queue_aware', 0, 0.2, -5), r('naive', 5, 0.1, -1), r('queue_aware', 5, 0.3, 2)];
  const invented = [{ invented_profit_usd: 15 }, { invented_profit_usd: -3 }, { invented_profit_usd: 0 }];
  assert.deepEqual(C.modelFacts(runs, invented), { runs: 4, netNeg: 2, pairs: 2, naiveRateHigher: 1, inventedPos: 1, inventedNeg: 1 });
});

test('the committed study: the model counts in the page text', () => {
  const S = loadData('study.js', 'TICKFORGE_STUDY');
  assert.deepEqual(C.modelFacts(S.runs, S.invented), { runs: 80, netNeg: 65, pairs: 40, naiveRateHigher: 40, inventedPos: 31, inventedNeg: 9 });
});

test('the committed study: the latency counts in the page text', () => {
  const S = loadData('study.js', 'TICKFORGE_STUDY');
  const f = C.latencyFacts(S.runs, 10000000);
  assert.equal(f.pairs, 8);
  assert.equal(f.rateUp, 8, 'fill rate higher at 10 ms in all 8');
  assert.equal(f.filledDown, 2, 'filled shares lower in only 2');
  assert.equal(f.acceptedDown, 8, 'fewer shares quoted in all 8');
  assert.equal(f.crossUp, 8);
  assert.equal(f.execDown, 5);
  assert.equal(f.perShareDown, 5);
  assert.deepEqual(f.perShareExceptions.map(e => e.strategy + ' ' + e.symbol),
    ['symmetric COLB', 'avellaneda_stoikov MSFT', 'avellaneda_stoikov COLB']);
});

test('the committed study: the horizon-0 split counts in the page text', () => {
  const S = loadData('study.js', 'TICKFORGE_STUDY');
  const f = C.splitFacts(S.split);
  assert.equal(f.cells, 8);
  assert.equal(f.minShare, 0.4021);
  assert.equal(f.maxShare, 0.9406);
  assert.equal(f.runs, 80);
  assert.equal(f.driftNeg, 80, 'the drift after the event is against the fill in every run');
  assert.equal(f.crossCells, 8);
  assert.equal(f.crossBack, 6);
});
