/* Tickforge viewer: tiny SVG chart builders (strings, no DOM, no libraries).
 * Colours are CSS variables defined in style.css, so the charts follow light/dark. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TFCharts = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* Round tick values that cover [min, max] (about `count` of them). */
  function niceTicks(min, max, count) {
    if (!(max > min)) { max = min + 1; }
    var span = max - min;
    var raw = span / Math.max(1, count);
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var norm = raw / mag;
    var step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    var lo = Math.floor(min / step) * step;
    var hi = Math.ceil(max / step) * step;
    var ticks = [];
    for (var v = lo; v <= hi + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
    return ticks;
  }

  function n1(x) { return (Math.round(x * 10) / 10).toString(); }

  /* A line chart with one point per category on the x axis.
   *   opts.series: [{ name, cssColor, values: [number|null], dash }]
   *   opts.xLabels: category labels; opts.yFormat(v): axis/tooltip text. */
  function lineChart(opts) {
    var W = opts.width || 520;
    var H = opts.height || 230;
    var m = { l: 62, r: 16, t: 14, b: 34 };
    var all = [0];
    opts.series.forEach(function (s) { s.values.forEach(function (v) { if (v !== null) all.push(v); }); });
    var ticks = niceTicks(Math.min.apply(null, all), Math.max.apply(null, all), 4);
    var y0 = ticks[0];
    var y1 = ticks[ticks.length - 1];
    var n = opts.xLabels.length;
    function x(i) { return m.l + (n === 1 ? (W - m.l - m.r) / 2 : (i * (W - m.l - m.r)) / (n - 1)); }
    function y(v) { return m.t + ((y1 - v) * (H - m.t - m.b)) / (y1 - y0); }
    var out = ['<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(opts.ariaLabel || '') + '" class="chart">'];
    ticks.forEach(function (t) {
      out.push('<line class="grid' + (t === 0 ? ' zero' : '') + '" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + n1(y(t)) + '" y2="' + n1(y(t)) + '"/>');
      out.push('<text class="tick" x="' + (m.l - 8) + '" y="' + n1(y(t) + 4) + '" text-anchor="end">' + esc(opts.yFormat(t)) + '</text>');
    });
    opts.xLabels.forEach(function (l, i) {
      out.push('<text class="tick" x="' + n1(x(i)) + '" y="' + (H - 12) + '" text-anchor="middle">' + esc(l) + '</text>');
    });
    opts.series.forEach(function (s) {
      var d = '';
      var pts = [];
      s.values.forEach(function (v, i) {
        if (v === null) return;
        d += (d ? 'L' : 'M') + n1(x(i)) + ' ' + n1(y(v));
        pts.push('<circle cx="' + n1(x(i)) + '" cy="' + n1(y(v)) + '" r="3.5" fill="' + s.cssColor + '"><title>' +
          esc(s.name + ', ' + opts.xLabels[i] + ': ' + opts.yFormat(v)) + '</title></circle>');
      });
      out.push('<path class="series" d="' + d + '" stroke="' + s.cssColor + '"' + (s.dash ? ' stroke-dasharray="' + s.dash + '"' : '') + ' fill="none"/>');
      out.push(pts.join(''));
    });
    out.push('</svg>');
    return out.join('');
  }

  /* Two bars (naive, queue-aware) around a zero line, with their values written on them.
   *   opts: { naive, queue, format(v), naiveName, queueName, ariaLabel } */
  function barPair(opts) {
    var W = 220;
    var H = 170;
    var top = 26;
    var bottom = H - 26;
    var lo = Math.min(0, opts.naive, opts.queue);
    var hi = Math.max(0, opts.naive, opts.queue);
    if (hi === lo) hi = lo + 1;
    function y(v) { return top + ((hi - v) * (bottom - top)) / (hi - lo); }
    var zero = y(0);
    var out = ['<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(opts.ariaLabel || '') + '" class="chart bars">'];
    out.push('<line class="grid zero" x1="8" x2="' + (W - 8) + '" y1="' + n1(zero) + '" y2="' + n1(zero) + '"/>');
    [[opts.naive, 38, 'var(--naive)', opts.naiveName], [opts.queue, 124, 'var(--queue)', opts.queueName]].forEach(function (b) {
      var v = b[0];
      var yv = y(v);
      var h = Math.max(1.5, Math.abs(yv - zero));
      var yTop = v >= 0 ? zero - h : zero;
      var labelY = v >= 0 ? yTop - 6 : yTop + h + 14;
      out.push('<rect x="' + b[1] + '" y="' + n1(yTop) + '" width="58" height="' + n1(h) + '" fill="' + b[2] + '"><title>' +
        esc(b[3] + ': ' + opts.format(v)) + '</title></rect>');
      out.push('<text class="value" x="' + (b[1] + 29) + '" y="' + n1(labelY) + '" text-anchor="middle">' + esc(opts.format(v)) + '</text>');
    });
    out.push('</svg>');
    return out.join('');
  }

  return { niceTicks: niceTicks, lineChart: lineChart, barPair: barPair, esc: esc };
});
