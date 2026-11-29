/* Tickforge viewer: wires the exported replay and the study numbers to the page.
 * All logic that can be tested lives in core.js and charts.js; this file only reads
 * the DOM and draws. */
(function () {
  'use strict';

  var C = window.TFCore;
  var K = window.TFCharts;
  var $ = function (id) { return document.getElementById(id); };
  var MINUS = '−';
  var MU = 'µ';

  function signedDollars(v, decimals) {
    var s = '$' + K.esc(Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
    return (v < 0 && Math.abs(v) >= Math.pow(10, -decimals) / 2 ? MINUS : '') + s;
  }
  function plusDollars(v) { return (v > 0 ? '+' : '') + signedDollars(v, 2); }

  /* ================= Replay viewer ================= */

  function initReplay() {
    var raw = window.TICKFORGE_REPLAY;
    if (!raw || !C) { $('fail').hidden = false; return; }
    var data = C.decode(raw);
    var meta = data.meta;
    var duration = meta.end_ns - meta.start_ns;
    var frames = data.frames;
    var trackNames = ['Queue-aware', 'Naive (filled on touch)'];
    var state = { t: 0, playing: false, speed: 10, track: 0, last: 0, raf: 0, shownFill: -1 };
    var speeds = [1, 5, 10, 25, 50];

    // Start where our first order is already resting, so the first picture shows the queue.
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].orders[0] && frames[i].orders[0].length) { state.t = frames[i].t; break; }
    }

    var scrub = $('scrub');
    scrub.max = Math.round(duration / 1e6);

    // Controls
    speeds.forEach(function (s) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.textContent = s + 'x';
      b.setAttribute('aria-pressed', String(s === state.speed));
      b.setAttribute('aria-label', 'Speed ' + s + ' times real time');
      b.onclick = function () {
        state.speed = s;
        Array.prototype.forEach.call($('speeds').children, function (c) { c.setAttribute('aria-pressed', String(c === b)); });
      };
      $('speeds').appendChild(b);
    });
    [['queue', 'Queue-aware'], ['naive', 'Naive']].forEach(function (m, idx) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.dataset.model = m[0];
      b.textContent = m[1];
      b.setAttribute('aria-pressed', String(idx === state.track));
      b.onclick = function () { state.track = idx; Array.prototype.forEach.call($('models').children, function (c) { c.setAttribute('aria-pressed', String(c === b)); }); render(); };
      $('models').appendChild(b);
    });

    $('play').onclick = toggle;
    scrub.oninput = function () { pause(); state.t = Number(scrub.value) * 1e6; render(); };
    $('stepFwd').onclick = function () { pause(); step(1); };
    $('stepBack').onclick = function () { pause(); step(-1); };
    $('nextFill').onclick = function () { pause(); jumpFill(1); };
    $('prevFill').onclick = function () { pause(); jumpFill(-1); };
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (e.target && e.target.id === 'scrub' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
      if (tag === 'BUTTON' && e.key === ' ') return;
      if (e.key === ' ' && tag !== 'INPUT') { e.preventDefault(); toggle(); }
      else if (e.key === 'ArrowRight') { pause(); step(1); }
      else if (e.key === 'ArrowLeft') { pause(); step(-1); }
    });

    // Timeline lanes with one marker per fill.
    function buildLanes() {
      [['laneQ', 0], ['laneN', 1]].forEach(function (l) {
        var lane = $(l[0]);
        lane.innerHTML = '';
        C.fillsOf(data.fills, l[1]).forEach(function (f) {
          var m = document.createElement('button');
          m.type = 'button';
          m.className = 'tick-fill';
          m.style.left = (f.t / duration * 100) + '%';
          m.dataset.t = f.t;
          m.title = (f.side === C.BUY ? 'Bought ' : 'Sold ') + f.qty + ' at $' + C.price(f.price) + ', ' + C.clock(meta.start_ns, f.t);
          m.setAttribute('aria-label', m.title);
          m.style.zIndex = 3;
          m.onclick = function (ev) { ev.stopPropagation(); pause(); state.track = l[1]; syncModelButtons(); state.t = f.t; render(); };
          lane.appendChild(m);
        });
      });
    }
    function syncModelButtons() {
      Array.prototype.forEach.call($('models').children, function (c, idx) { c.setAttribute('aria-pressed', String(idx === state.track)); });
    }
    buildLanes();

    function frameNow() { return frames[C.indexAt(frames, state.t)]; }

    function step(dir) {
      var idx = C.indexAt(frames, state.t);
      var j = Math.max(0, Math.min(frames.length - 1, idx + dir));
      state.t = frames[j].t;
      render();
    }
    function jumpFill(dir) {
      var t = C.neighbourFill(data.fills, state.track, frameNow().t, dir);
      if (t === null) { toast('No ' + (dir > 0 ? 'later' : 'earlier') + ' fill in this model'); return; }
      state.t = t;
      render();
    }

    function toggle() { state.playing ? pause() : play(); }
    function play() {
      if (state.t >= duration - 1) state.t = 0;
      state.playing = true;
      state.last = performance.now();
      $('play').textContent = 'Pause';
      state.raf = requestAnimationFrame(loop);
    }
    function pause() {
      state.playing = false;
      cancelAnimationFrame(state.raf);
      $('play').textContent = state.t >= duration - 1 ? 'Replay' : 'Play';
    }
    function loop(now) {
      if (!state.playing) return;
      var before = frameNow().t;
      state.t = Math.min(duration, state.t + (now - state.last) * 1e6 * state.speed);
      state.last = now;
      render(C.fillsBetween(data.fills, state.track, before, frameNow().t));
      if (state.t >= duration) { pause(); return; }
      state.raf = requestAnimationFrame(loop);
    }

    var toastTimer = 0;
    function toast(text) {
      var el = $('toast');
      el.textContent = text;
      el.classList.add('on');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { el.classList.remove('on'); }, 1800);
    }

    /* ---------- drawing ---------- */
    function render(hits) {
      var fr = frameNow();
      var track = state.track;
      var naive = track === 1;

      $('clock').textContent = C.clock(meta.start_ns, fr.t);
      scrub.value = Math.round(state.t / 1e6);
      $('modelNote').textContent = naive
        ? 'The common shortcut: the whole order fills the first time anyone trades at its price. The queue is ignored, so the shares ahead are shown but do not count.'
        : 'An order fills only when enough volume trades to reach it. The shares ahead of it have to trade or be cancelled first.';

      // Ladder
      var lad = C.ladderRows(fr, track);
      var scale = C.barScale(lad.rows, 400);
      var html = '';
      var spreadDone = false;
      var flashed = hits && hits.length;
      lad.rows.forEach(function (r) {
        if (!spreadDone && r.side === C.BUY) { html += spreadRow(fr); spreadDone = true; }
        html += rowHtml(r, scale, naive, flashed);
      });
      if (!spreadDone) html += spreadRow(fr);
      if (!fr.asks.length && !lad.rows.some(function (r) { return r.side === C.SELL; })) html = '<div class="empty-side">No offers resting</div>' + html;
      if (!fr.bids.length && !lad.rows.some(function (r) { return r.side === C.BUY; })) html += '<div class="empty-side">No bids resting</div>';
      $('rows').innerHTML = html;
      $('away').textContent = lad.away.length ? 'Also resting, outside the six levels shown: ' + lad.away.map(function (o) { return (o.side === C.BUY ? 'buy ' : 'sell ') + o.open + ' at $' + C.price(o.price); }).join('; ') + '.' : '';

      // Orders panel
      var ordersHtml = '';
      [C.BUY, C.SELL].forEach(function (side) {
        var list = (fr.orders[track] || []).filter(function (o) { return o.side === side; });
        var word = side === C.BUY ? 'Buy' : 'Sell';
        if (!list.length) {
          ordersHtml += '<div class="order"><span class="what ' + (side === C.BUY ? 'buy' : 'sell') + '">' + word + '</span> <span class="state">Nothing resting</span></div>';
          return;
        }
        list.forEach(function (o) {
          var row = null;
          lad.rows.forEach(function (r) { if (r.side === o.side && r.price === o.price) row = r; });
          var level = row ? row.shares : 0;
          var behind = Math.max(0, level - o.ahead);
          var state_;
          if (naive) state_ = 'Fills on the first trade at this price.';
          else if (o.ahead === 0) state_ = 'At the front. The next trade at this price fills it.';
          else state_ = C.thousands(o.ahead) + ' shares ahead; ' + C.thousands(behind) + ' behind.';
          ordersHtml += '<div class="order"><div class="what ' + (side === C.BUY ? 'buy' : 'sell') + '">' + word + ' <span>' + o.open + ' at $' + C.price(o.price) + '</span></div><div class="state">' + K.esc(state_) + '</div>' +
            (naive ? '<div class="state">' + C.thousands(o.ahead) + ' shares are ahead of it in the real queue.</div>' : '') + '</div>';
        });
      });
      $('orders').innerHTML = ordersHtml;

      // Position
      var acc = C.account(data.fills, track, fr.t, fr.mid2);
      var accT = [C.account(data.fills, 0, fr.t, fr.mid2), C.account(data.fills, 1, fr.t, fr.mid2)];
      $('acct').innerHTML =
        '<dt>Inventory</dt><dd>' + (acc.inventory > 0 ? '+' : '') + acc.inventory + ' shares</dd>' +
        '<dt>Fills</dt><dd>' + acc.fills + ' (' + acc.shares + ' shares)</dd>' +
        '<dt>Profit and loss</dt><dd class="' + (acc.mtm < 0 ? 'neg' : '') + '">' + C.dollars(acc.mtm, 2) + '</dd>';
      $('nameQ').innerHTML = 'Queue-aware <b>' + accT[0].fills + '/' + C.fillsOf(data.fills, 0).length + '</b>';
      $('nameN').innerHTML = 'Naive <b>' + accT[1].fills + '/' + C.fillsOf(data.fills, 1).length + '</b>';
      $('nameQ').className = 'lane-name q';
      $('nameN').className = 'lane-name n';
      Array.prototype.forEach.call(document.querySelectorAll('.tick-fill'), function (el) { el.classList.toggle('future', Number(el.dataset.t) > fr.t); });

      // Fills list for the selected model
      var mine = C.fillsOf(data.fills, track).filter(function (f) { return f.t <= fr.t; });
      $('fillList').innerHTML = mine.length ? mine.slice().reverse().map(function (f) {
        return '<li><button type="button" data-t="' + f.t + '"><span class="t">' + C.clock(meta.start_ns, f.t) + '</span><span>' +
          (f.side === C.BUY ? 'Bought ' : 'Sold ') + f.qty + ' at $' + C.price(f.price) + '</span></button></li>';
      }).join('') : '<li class="none">No fills yet.</li>';
      Array.prototype.forEach.call($('fillList').querySelectorAll('button'), function (b) {
        b.onclick = function () { pause(); state.t = Number(b.dataset.t); render(); };
      });

      // Tape
      var prints = C.tapeBefore(data.tape, fr.t, 7);
      $('tape').innerHTML = prints.length ? prints.map(function (p) {
        var hidden = p.type === 'P', cross = p.type === 'Q', noPrint = p.type === 'C' && p.flag === 'N';
        var label = cross ? 'Cross' : hidden ? 'Hidden' : (p.side === C.BUY ? 'At bid' : 'At ask');
        var cls = cross || hidden || noPrint ? 'dim' : (p.side === C.BUY ? 'bidc' : 'askc');
        return '<li><span class="t">' + C.clock(meta.start_ns, p.t).slice(3) + '</span><span class="' + cls + '">' + p.shares + ' at $' + C.price(p.price) + '</span><span class="dim">' + label + (noPrint ? ', not printed' : '') + '</span></li>';
      }).join('') : '<li class="none">No trades yet.</li>';

      if (flashed) {
        var f = hits[hits.length - 1];
        toast((f.side === C.BUY ? 'Bought ' : 'Sold ') + f.qty + ' at $' + C.price(f.price));
      }
      if (!state.playing) $('play').textContent = state.t >= duration - 1 ? 'Replay' : 'Play';
    }

    function spreadRow(fr) {
      if (!fr.bids.length || !fr.asks.length) return '<div class="gap"><span>One-sided book</span><span></span></div>';
      var sp = fr.asks[0].p - fr.bids[0].p;
      return '<div class="gap"><span>Spread <b>$' + (sp / 10000).toFixed(2) + '</b></span><span>Midpoint <b>$' + ((fr.bids[0].p + fr.asks[0].p) / 2 / 10000).toFixed(3) + '</b></span></div>';
    }

    function rowHtml(r, scale, naive, flashed) {
      var cls = r.side === C.SELL ? 'ask' : 'bid';
      var split = C.queueSplit(r);
      var bar, extra = '';
      if (!split) {
        bar = '<span class="seg real" style="width:' + (r.shares / scale * 100) + '%"></span>';
      } else {
        bar = '<span class="seg ahead" style="width:' + (split.ahead / scale * 100) + '%"></span>' +
          '<span class="seg ours" style="width:' + (split.ours / scale * 100) + '%"></span>' +
          '<span class="seg behind" style="width:' + (split.behind / scale * 100) + '%"></span>';
        extra = '<div class="q"><b>' + C.thousands(split.ahead) + '</b> ahead · ours <b>' + split.ours + '</b> · <b>' + C.thousands(split.behind) + '</b> behind' +
          (naive ? ' (ignored by this model)' : (split.ahead === 0 ? ' · front of the queue' : '')) + '</div>';
      }
      return '<div class="row ' + cls + (split ? ' mine' : '') + (split && flashed ? ' flash' : '') + '"><div class="px">' + C.price(r.price) + '</div><div class="bar">' + bar + '</div><div class="sz">' + C.thousands(r.shares) + '</div>' + extra + '</div>';
    }

    $('caption').innerHTML = 'Real data: ' + K.esc(meta.symbol) + ' (Columbia Banking System), ' + K.esc(meta.date) + ', ' + C.clock(meta.start_ns, 0).slice(0, 8) + ' to ' +
      C.clock(meta.end_ns, 0).slice(0, 8) + ' ET, ' + C.thousands(meta.window_messages) + ' feed messages. The strategy keeps a 100-share post-only order at the best bid and at the best ask, with ' +
      (meta.order_latency_ns / 1000) + ' ' + MU + 's order latency. In this window the queue-aware model filled ' + meta.tracks[0].filled_shares + ' shares in ' + meta.tracks[0].fills +
      ' fills and the naive model ' + meta.tracks[1].filled_shares + ' shares in ' + meta.tracks[1].fills + '. The window was picked by a fixed rule, the busiest four minutes by message count, before any simulation ran. It shows how the mechanics work and is not evidence of an edge.';

    render();
  }

  /* ================= Study charts ================= */

  function initStudy() {
    var S = window.TICKFORGE_STUDY;
    if (!S) return;
    var strategies = [['symmetric', 'Symmetric quoter'], ['avellaneda_stoikov', 'Avellaneda-Stoikov']];
    var symbols = ['AAPL', 'MSFT', 'INTC', 'COLB'];
    var latLabel = { 0: '0', 10000: '10 ' + MU + 's', 100000: '100 ' + MU + 's', 1000000: '1 ms', 10000000: '10 ms' };
    var horLabel = { 0: '0', 1000000: '1 ms', 10000000: '10 ms', 100000000: '100 ms', 1000000000: '1 s', 10000000000: '10 s', 60000000000: '60 s' };
    var st = { strategy: 'symmetric', latency: 0, symbol: 'MSFT' };

    function run(strategy, symbol, model, latency) {
      return S.runs.filter(function (r) { return r.strategy === strategy && r.symbol === symbol && r.model === model && r.latency_ns === latency; })[0];
    }
    function pct(x) { return (x * 100).toFixed(1) + '%'; }

    function controls(el, items, current, onPick, labelOf) {
      el.innerHTML = '';
      items.forEach(function (it) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn';
        b.textContent = labelOf(it);
        b.setAttribute('aria-pressed', String(it === current || (Array.isArray(it) && it[0] === current)));
        b.onclick = function () { onPick(Array.isArray(it) ? it[0] : it); };
        el.appendChild(b);
      });
    }

    // Counts quoted in the static text, computed from the data (never typed in).
    var M = C.modelFacts(S.runs, S.invented);
    $('netNeg').textContent = M.netNeg;
    $('runCount').textContent = M.runs;
    $('modelText').textContent = 'Across all ' + M.pairs + ' pairs of runs the naive model reported a higher fill rate than the queue-aware one in ' + M.naiveRateHigher +
      '. Its P&L was higher in ' + M.inventedPos + ' pairs and lower in ' + M.inventedNeg + ', so it misstates profit in both directions. Pick a latency to compare.';

    function draw() {
      controls($('stratControls'), strategies, st.strategy, function (v) { st.strategy = v; draw(); }, function (it) { return it[1]; });
      controls($('latControls'), S.latencies_ns, st.latency, function (v) { st.latency = v; draw(); }, function (v) { return 'Latency ' + latLabel[v]; });
      controls($('symControls'), symbols, st.symbol, function (v) { st.symbol = v; draw(); }, function (v) { return v; });

      // Bars: naive vs queue-aware at the chosen latency, one panel per stock.
      $('bars').innerHTML = symbols.map(function (sym) {
        var inv = S.invented.filter(function (r) { return r.strategy === st.strategy && r.symbol === sym && r.latency_ns === st.latency; })[0];
        var n = run(st.strategy, sym, 'naive', st.latency);
        var q = run(st.strategy, sym, 'queue_aware', st.latency);
        var svg = K.barPair({
          naive: inv.pnl_naive_usd, queue: inv.pnl_queue_aware_usd, format: function (v) { return signedDollars(v, Math.abs(v) < 100 ? 2 : 0); },
          naiveName: 'Naive', queueName: 'Queue-aware',
          ariaLabel: sym + ': P&L naive ' + signedDollars(inv.pnl_naive_usd, 2) + ', queue-aware ' + signedDollars(inv.pnl_queue_aware_usd, 2)
        });
        return '<figure><figcaption>' + sym + '</figcaption>' + svg +
          '<div class="sub">Naive minus queue-aware: <b>' + plusDollars(inv.invented_profit_usd) + '</b><br>Fill rate <b>' + pct(n.fill_rate) + '</b> naive, <b>' + pct(q.fill_rate) + '</b> queue-aware</div></figure>';
      }).join('');

      // Latency curves for the chosen stock.
      var lats = S.latencies_ns;
      function series(model, key) { return lats.map(function (l) { return run(st.strategy, st.symbol, model, l)[key]; }); }
      var xl = lats.map(function (l) { return latLabel[l]; });
      var mk = function (key, fmt, label) {
        return K.lineChart({
          xLabels: xl, yFormat: fmt, ariaLabel: label,
          series: [{ name: 'Naive', cssColor: 'var(--naive)', values: series('naive', key), dash: '6 5' }, { name: 'Queue-aware', cssColor: 'var(--queue)', values: series('queue_aware', key) }]
        });
      };
      $('chartPnl').innerHTML = mk('pnl_usd', function (v) { return signedDollars(v, 0); }, 'P&L against latency for ' + st.symbol);
      $('chartRate').innerHTML = mk('fill_rate', function (v) { return (v * 100).toFixed(0) + '%'; }, 'Fill rate against latency for ' + st.symbol);
      var q0 = run(st.strategy, st.symbol, 'queue_aware', 0), q1 = run(st.strategy, st.symbol, 'queue_aware', 10000000);
      var pps0 = q0.pnl_usd / q0.filled_shares, pps1 = q1.pnl_usd / q1.filled_shares;
      var F = C.latencyFacts(S.runs, 10000000);
      var nameOf = function (id) { return strategies.filter(function (s) { return s[0] === id; })[0][1]; };
      var names = F.perShareExceptions.map(function (e) { return nameOf(e.strategy) + ' on ' + e.symbol; });
      var exceptions = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names.join('');
      $('latencyText').textContent = 'Queue-aware, ' + nameOf(st.strategy) + ' on ' + st.symbol + ': from zero latency to 10 ms the fill rate goes from ' +
        pct(q0.fill_rate) + ' to ' + pct(q1.fill_rate) + ', filled shares from ' + C.thousands(q0.filled_shares) + ' to ' + C.thousands(q1.filled_shares) +
        ', and P&L from ' + signedDollars(q0.pnl_usd, 2) + ' to ' + signedDollars(q1.pnl_usd, 2) + ' (per filled share, ' + signedDollars(pps0, 4) + ' to ' + signedDollars(pps1, 4) + '). ' +
        'Across the ' + F.pairs + ' strategy and stock pairs the fill rate was higher at 10 ms in ' + F.rateUp + '. Part of that is a smaller denominator: a slower strategy sends fewer orders, and shares quoted fell in ' +
        F.acceptedDown + '. Filled shares were higher in ' + (F.pairs - F.filledDown) + ' and lower in ' + F.filledDown + '. Fills from a real order arriving at our price rose in ' +
        F.crossUp + ' and fills from real trades fell in ' + F.execDown + '. One reading that fits these counts, not tested on its own: a slower strategy leaves stale quotes in the book and incoming orders pick them off. ' +
        'Profit per filled share was lower in ' + F.perShareDown + ' of ' + F.pairs + (exceptions ? '; the exceptions are ' + exceptions + '.' : '.');

      // Markouts at latency 0.
      var hs = S.horizons_ns;
      function mo(model) {
        return hs.map(function (h) {
          var m = S.markouts.filter(function (x) { return x.strategy === st.strategy && x.symbol === st.symbol && x.model === model && x.horizon_ns === h; })[0];
          return m ? m.mid_cents : null;
        });
      }
      $('chartMarkout').innerHTML = K.lineChart({
        width: 720, height: 250, xLabels: hs.map(function (h) { return horLabel[h]; }), yFormat: function (v) { return v.toFixed(2); },
        ariaLabel: 'Midpoint move after a fill, against horizon, for ' + st.symbol,
        series: [{ name: 'Naive', cssColor: 'var(--naive)', values: mo('naive'), dash: '6 5' }, { name: 'Queue-aware', cssColor: 'var(--queue)', values: mo('queue_aware') }]
      });
      function cents(v) { return (v < 0 ? MINUS : '') + Math.abs(v).toFixed(2); }
      var sp = S.split.filter(function (x) { return x.strategy === st.strategy && x.symbol === st.symbol && x.model === 'queue_aware' && x.latency_ns === 0 && x.trigger_class === 'all'; })[0];
      var SF = C.splitFacts(S.split);
      $('markoutText').textContent = 'Horizon zero compares the midpoint just before the message that filled us with the midpoint after every message in that same nanosecond. ' +
        'That is the fill event itself, not other traders reacting to it, and much of it is mechanical: the trade that filled us also took the last shares at our price, or the order that would have traded with us still shows in the real book as the new best price. For ' +
        st.symbol + ' (queue-aware) the midpoint moves ' + cents(sp.h0_cents) + ' cents per share at horizon zero, ' + cents(sp.trigger_cents) + ' of it from the filling message alone, and a further ' +
        cents(sp.drift_1s_cents) + ' over the next second. Across the ' + SF.cells + ' queue-aware cells the filling message alone is ' + Math.round(SF.minShare * 100) + '% to ' + Math.round(SF.maxShare * 100) +
        '% of the horizon-zero move. The move after the event has no mechanical part, and it is against the fill in ' + SF.driftNeg + ' of ' + SF.runs + ' runs: that is the adverse selection these data show most cleanly.';
    }
    draw();
  }

  initReplay();
  initStudy();
})();
