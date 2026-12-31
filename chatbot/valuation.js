// Is a stock over- or underpriced? Two standard checks, plain arithmetic, no AI and no live data.
//
// 1. Similar companies: earnings per share x the price-to-earnings ratio (P/E) similar companies trade at.
// 2. Future earnings:   grow earnings for five years, value them at that same P/E, then discount
//                       back to today at the yearly return an investor wants. Dividends are left out.
//
// The result is an estimate that depends on the numbers typed in. It doesn't predict a price.
(function (root) {
  "use strict";

  var YEARS = 5;
  var MARGIN = 0.15; // within 15% of fair value counts as fairly priced

  // growth and wanted are fractions, such as 0.12 for 12% a year.
  function value(price, eps, growth, pe, wanted) {
    if (!(eps > 0)) return null; // without a profit, neither check works
    var peers = eps * pe;
    var future = peers * Math.pow((1 + growth) / (1 + wanted), YEARS);
    var fair = (peers + future) / 2, gap = price / fair - 1;
    var above = price > peers && price > future, below = price < peers && price < future;
    var verdict = above && gap > MARGIN ? "expensive" : below && gap < -MARGIN ? "cheap" : "fair";
    return {
      peers: peers, future: future, fair: fair, gap: gap, verdict: verdict,
      // More than 15% off on average, yet the two checks point in opposite directions.
      split: verdict === "fair" && Math.abs(gap) > MARGIN,
      // The yearly growth at which the second check equals today's price.
      implied: (1 + wanted) * Math.pow(price / peers, 1 / YEARS) - 1,
      // For the sale mix: 0 = sell first, 1 = keep. Further above fair value means sell sooner.
      keep: verdict === "fair" ? 0.5 : Math.max(0, Math.min(1, 0.5 - gap)),
    };
  }

  var api = { value: value, YEARS: YEARS, MARGIN: MARGIN };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OrbitValuation = api;
})(typeof window !== "undefined" ? window : this);
