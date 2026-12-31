// Finds which shares to sell to raise a budget. Plain arithmetic, no AI and no predictions.
// Used by decision.js in the page and by tests in Node.
//
// Each holding: { ticker, shares, cost, price, view } where cost is the average price paid per
// share and view is "expensive", "fair" or "cheap", from valuation.js or the visitor's own opinion.
// An optional keep, from 0 (sell first) to 1 (hold on to it), says how far off the price is.
//
// Tax model (a US company selling stock it holds as an investment): gains and losses offset
// each other, and only a net gain is taxed, at one flat rate. A net loss saves nothing this year.
(function (root) {
  "use strict";

  var VIEW_COST = { expensive: 0, fair: 0.5, cheap: 1 };
  var EPS = 1e-7;

  function totals(holdings, sold, rate) {
    var t = { proceeds: 0, gains: 0, losses: 0 };
    holdings.forEach(function (h, i) {
      var g = sold[i] * (h.price - h.cost);
      t.proceeds += sold[i] * h.price;
      if (g > 0) t.gains += g; else t.losses -= g;
    });
    t.net = t.gains - t.losses;
    t.tax = Math.max(0, t.net) * rate;
    t.after = t.proceeds - t.tax;
    return t;
  }

  // Selling another share always adds cash after tax, so rounding up keeps the budget covered.
  // Then hand back any whole share that isn't needed.
  function roundUp(holdings, x, budget, rate) {
    var sold = x.map(function (v, i) { return Math.max(0, Math.min(holdings[i].shares, Math.ceil(v - 1e-6))); });
    var order = holdings.map(function (_, i) { return i; }).sort(function (a, b) { return holdings[b].price - holdings[a].price; });
    order.forEach(function (i) {
      if (sold[i] < 1 || sold[i] === x[i]) return;
      sold[i] -= 1;
      if (totals(holdings, sold, rate).after < budget - EPS) sold[i] += 1;
    });
    return sold;
  }

  // The best mix is a small linear program:
  //   minimize  (1 - w) * tax  +  w * rate * (value sold, weighted by how cheap it looks)
  //   so that   cash after tax = budget,  and  0 <= shares sold <= shares held
  // Unused losses get a tiny cost, so gains and losses balance out when nothing else decides.
  // Some best answer has at most two variables strictly between their limits, so checking every
  // such corner gives the exact answer. With 8 holdings that is about 11,000 corners.
  function bestShares(holdings, budget, rate, w) {
    var n = holdings.length;
    var pos = n, neg = n + 1, m = n + 2; // net gain = pos - neg
    var a = [], b = [], c = [], cap = [];
    holdings.forEach(function (h, i) {
      a[i] = h.price;
      b[i] = h.price - h.cost;
      c[i] = w * rate * (h.keep === undefined ? VIEW_COST[h.view] : h.keep) * h.price + 1e-6 * h.price;
      cap[i] = h.shares;
    });
    a[pos] = -rate; b[pos] = -1; c[pos] = (1 - w) * rate; cap[pos] = Infinity;
    a[neg] = 0; b[neg] = 1; c[neg] = 1e-4; cap[neg] = Infinity;

    var best = null, bestCost = Infinity;
    for (var i = 0; i < m; i++) {
      for (var j = i + 1; j < m; j++) {
        var det = a[i] * b[j] - a[j] * b[i];
        if (Math.abs(det) < 1e-12) continue;
        var others = [];
        for (var k = 0; k < n; k++) if (k !== i && k !== j) others.push(k);
        for (var mask = 0; mask < 1 << others.length; mask++) {
          var ra = budget, rb = 0, cost = 0;
          for (var q = 0; q < others.length; q++) {
            if (mask & (1 << q)) {
              var o = others[q];
              ra -= a[o] * cap[o]; rb -= b[o] * cap[o]; cost += c[o] * cap[o];
            }
          }
          var xi = (ra * b[j] - a[j] * rb) / det;
          var xj = (a[i] * rb - ra * b[i]) / det;
          if (xi < -EPS || xj < -EPS || xi > cap[i] + EPS || xj > cap[j] + EPS) continue;
          cost += c[i] * xi + c[j] * xj;
          if (cost < bestCost - 1e-9) {
            bestCost = cost;
            best = { i: i, j: j, xi: xi, xj: xj, others: others, mask: mask };
          }
        }
      }
    }
    if (!best) return null;
    var x = holdings.map(function () { return 0; });
    best.others.forEach(function (o, q) { if (best.mask & (1 << q)) x[o] = cap[o]; });
    if (best.i < n) x[best.i] = Math.max(0, best.xi);
    if (best.j < n) x[best.j] = Math.max(0, best.xj);
    return x;
  }

  // For comparison: sell the same share of every holding.
  function evenShares(holdings, budget, rate) {
    var lo = 0, hi = 1;
    for (var i = 0; i < 60; i++) {
      var mid = (lo + hi) / 2;
      var after = totals(holdings, holdings.map(function (h) { return h.shares * mid; }), rate).after;
      if (after < budget) lo = mid; else hi = mid;
    }
    return holdings.map(function (h) { return h.shares * hi; });
  }

  function plan(holdings, budget, rate, w) {
    var all = totals(holdings, holdings.map(function (h) { return h.shares; }), rate);
    if (all.after < budget - EPS) return { shortfall: budget - all.after, max: all.after };
    var x = bestShares(holdings, budget, rate, w);
    if (!x) return { shortfall: 0, max: all.after };
    var sold = roundUp(holdings, x, budget, rate);
    var even = roundUp(holdings, evenShares(holdings, budget, rate), budget, rate);
    return { sold: sold, totals: totals(holdings, sold, rate), even: { sold: even, totals: totals(holdings, even, rate) } };
  }

  var api = { plan: plan, totals: totals, MAX_HOLDINGS: 8 };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OrbitFunding = api;
})(typeof window !== "undefined" ? window : this);
