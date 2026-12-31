// Product planner: 1) what an improvement costs, 2) which stock to sell to pay for it.
// Orbit's server returns the AI's estimate of days and part prices, plus official pay data.
// All arithmetic happens here and in funding.js. The AI then picks one of the ways to sell.
(function () {
  "use strict";

  var API_URL = "https://orbit-chatbot-henna.vercel.app/api/plan";
  var TIMEOUT_MS = 30000;
  var TAX_RATE = 0.21; // US federal corporate rate, 26 USC 11(b)
  var MARGIN = 0.15; // P/E within 15% of similar companies counts as fairly priced

  // A made-up portfolio. pe is the stock's price-to-earnings ratio, peers is what similar companies trade at.
  var PORTFOLIO = [
    { name: "Chipmaker", shares: 2000, cost: 90, price: 150, pe: 38, peers: 25 },
    { name: "Power utility", shares: 2500, cost: 85, price: 100, pe: 20, peers: 19 },
    { name: "Airline", shares: 5000, cost: 52, price: 40, pe: 10, peers: 10 },
    { name: "Grocery chain", shares: 4000, cost: 60, price: 55, pe: 13, peers: 18 },
  ].map(function (h) {
    var gap = h.pe / h.peers - 1;
    h.view = gap > MARGIN ? "expensive" : gap < -MARGIN ? "cheap" : "fair";
    h.keep = h.view === "fair" ? 0.5 : Math.max(0, Math.min(1, 0.5 - gap)); // 0 = sell first, 1 = hold on
    return h;
  });
  var LOOKS = { expensive: "Overpriced", fair: "Fairly priced", cheap: "Underpriced" };
  // Each way to sell leans more toward low tax or toward selling what looks overpriced.
  var WAYS = [["low_tax", 0], ["balanced", 0.5], ["overpriced_first", 1]];

  var $ = function (id) { return document.getElementById(id); };
  var form = $("plan-form"), productEl = $("p-product"), changeEl = $("p-change"), submitBtn = $("p-submit");
  var statusEl = $("p-status"), errorEl = $("p-error"), resultEl = $("p-result");
  var linesEl = $("p-lines"), totalEl = $("p-total"), adviceEl = $("p-advice"), tableEl = $("p-stocks"), sumEl = $("p-sum");
  var state = null; // { product, change, lines, ways, pick, reason }
  var pending = null;

  function el(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function money(x) {
    var cents = Math.abs(x) < 100 && Math.round(x) !== x;
    var s = Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
    return (x < 0 && Number(s.replace(/,/g, "")) !== 0 ? "−$" : "$") + s;
  }
  function count(x) { return x.toLocaleString("en-US", { maximumFractionDigits: 2 }); }
  function plural(word) {
    return /(s|x|ch|sh)$/i.test(word) ? word + "es" : /[^aeiou]y$/i.test(word) ? word.slice(0, -1) + "ies" : word + "s";
  }

  // ---------- Tabs ----------
  var tabs = [$("tab-plan"), $("tab-chat")];
  function showTab(tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute("aria-controls")).hidden = !on;
    });
    if (focus) tab.focus();
  }
  tabs.forEach(function (t, i) {
    t.addEventListener("click", function () { showTab(t); });
    t.addEventListener("keydown", function (e) {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); showTab(tabs[1 - i], true); }
    });
  });
  if (location.hash === "#chat") showTab(tabs[1]);
  document.querySelector(".skip").addEventListener("click", function (e) {
    if (!$("panel-plan").hidden) { e.preventDefault(); productEl.focus(); }
  });

  // ---------- Server ----------
  function ask(body) {
    if (pending) pending.abort();
    var controller = pending = new AbortController();
    var timedOut = false;
    var timer = setTimeout(function () { timedOut = true; controller.abort(); }, TIMEOUT_MS);
    return fetch(API_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: controller.signal,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || "Something went wrong (HTTP " + res.status + ").");
        return data;
      });
    }).catch(function (err) {
      if (pending !== controller) return new Promise(function () {}); // replaced by a newer request
      if (timedOut) throw new Error("Orbit took too long to answer. Please try again.");
      if (err.name === "TypeError") throw new Error("Couldn’t reach Orbit’s server. Check your connection and try again.");
      throw err;
    }).finally(function () { clearTimeout(timer); });
  }
  function setBusy(message) {
    var busy = !!message;
    statusEl.textContent = message || "";
    submitBtn.disabled = busy;
    form.setAttribute("aria-busy", busy ? "true" : "false");
    Array.prototype.forEach.call(document.querySelectorAll("#p-examples button"), function (b) { b.disabled = busy; });
  }
  function showError(message, retry) {
    setBusy("");
    errorEl.textContent = "";
    errorEl.appendChild(el("span", "", message));
    var b = el("button", "small-btn", "Try again");
    b.type = "button";
    b.addEventListener("click", function () { errorEl.hidden = true; retry(); });
    errorEl.appendChild(b);
    errorEl.hidden = false;
  }

  // ---------- Step 1: what it costs ----------
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var missing = [productEl, changeEl].filter(function (i) {
      var bad = !i.value.trim();
      i.setAttribute("aria-invalid", bad ? "true" : "false");
      return bad;
    });
    if (missing.length) {
      statusEl.textContent = "Enter a product and the improvement you want to make.";
      missing[0].focus();
      return;
    }
    if (!submitBtn.disabled) estimate(productEl.value.trim(), changeEl.value.trim());
  });
  $("p-examples").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b || submitBtn.disabled) return;
    productEl.value = b.getAttribute("data-product");
    changeEl.value = b.getAttribute("data-change");
    form.requestSubmit();
  });

  function estimate(product, change) {
    state = null;
    resultEl.hidden = true;
    errorEl.hidden = true;
    setBusy("Estimating the cost…");
    ask({ step: "estimate", product: product, change: change }).then(function (data) {
      state = { product: product, change: change, pick: null, reason: "", lines: data.work.map(function (w) {
        return { name: w.task, who: w.job, amount: w.days, unit: "day", price: w.day_cost, source: w.source };
      }).concat(data.buy.map(function (b) {
        return { name: b.item, amount: b.quantity, unit: b.unit, price: b.price };
      })) };
      renderLines();
      update();
      resultEl.hidden = false;
      setBusy("");
      recommend();
    }).catch(function (err) { showError(err.message, function () { estimate(product, change); }); });
  }

  function numberInput(line, key, label) {
    var i = el("input");
    i.type = "number"; i.min = 0; i.max = 1e7; i.step = "any"; i.inputMode = "decimal";
    i.value = line[key];
    i.setAttribute("aria-label", line.name + ": " + label);
    i.addEventListener("input", function () {
      var n = i.valueAsNumber, good = Number.isFinite(n) && n >= 0 && n <= 1e7;
      i.setAttribute("aria-invalid", good ? "false" : "true");
      line[key] = good ? n : NaN;
      state.reason = ""; // the numbers under the advice changed, so Orbit has to look again
      update();
    });
    i.addEventListener("change", recommend); // once the visitor is done typing
    return i;
  }
  function renderLines() {
    linesEl.textContent = "";
    state.lines.forEach(function (line) {
      var row = el("li", "line"), name = el("div", "line-name", line.name), math = el("div", "line-math");
      math.appendChild(numberInput(line, "amount", plural(line.unit)));
      math.appendChild(el("span", "", plural(line.unit) + " ×"));
      if (line.source) {
        var pay = el("a", "", money(line.price));
        pay.href = line.source;
        pay.target = "_blank";
        pay.rel = "noopener";
        pay.setAttribute("aria-label", money(line.price) + " a day, pay data for a " + line.who);
        math.appendChild(pay);
        name.appendChild(el("span", "", line.who));
      } else {
        var box = el("span", "usd");
        box.appendChild(numberInput(line, "price", "price for one " + line.unit));
        math.appendChild(box);
      }
      line.out = el("div", "line-total");
      row.appendChild(name);
      row.appendChild(math);
      row.appendChild(line.out);
      linesEl.appendChild(row);
    });
  }

  // ---------- Step 2: which stock to sell ----------
  function findWays(budget) {
    var seen = {};
    return WAYS.map(function (w) {
      var p = OrbitFunding.plan(PORTFOLIO, budget, TAX_RATE, w[1]);
      return { id: w[0], sold: p.sold, totals: p.totals };
    }).filter(function (w) {
      var key = String(w.sold);
      if (!w.sold || seen[key]) return false;
      return (seen[key] = true);
    });
  }
  function update() {
    var total = 0;
    state.lines.forEach(function (l) {
      var t = l.amount * l.price;
      total += t;
      l.out.textContent = Number.isFinite(t) ? money(t) : "–";
    });
    state.total = total;
    var ok = Number.isFinite(total) && total > 0;
    totalEl.textContent = ok ? money(total) : "–";
    state.ways = ok ? findWays(total) : [];
    renderStocks();
  }
  function renderStocks() {
    var way = state.ways.filter(function (w) { return w.id === state.pick; })[0] || state.ways[0];
    var ready = !!(way && state.reason);
    adviceEl.textContent = ready ? state.reason
      : !Number.isFinite(state.total) || state.total <= 0 ? "Fill in every number above to see what to sell."
      : !way ? "Selling every stock wouldn’t cover this. The whole portfolio is worth " + money(PORTFOLIO.reduce(function (t, h) { return t + h.shares * h.price; }, 0)) + " before tax."
      : "Orbit is choosing what to sell…";
    tableEl.parentNode.hidden = sumEl.hidden = !ready;
    if (!ready) return;
    tableEl.textContent = "";
    PORTFOLIO.forEach(function (h, i) {
      var n = way.sold[i], g = n * (h.price - h.cost), tr = el("tr", n ? "" : "kept");
      var name = el("th", "", h.name);
      name.scope = "row";
      tr.appendChild(name);
      var look = el("td", "look " + h.view, LOOKS[h.view]);
      look.appendChild(el("span", "", "P/E " + h.pe + ", similar firms " + h.peers));
      tr.appendChild(look);
      var sell = el("td", "", n ? count(n) + " of " + count(h.shares) : "Keep all");
      if (n) sell.appendChild(el("span", "", money(n * h.price)));
      tr.appendChild(sell);
      tr.appendChild(el("td", g < 0 ? "loss" : "", n ? money(g) : "–"));
      tableEl.appendChild(tr);
    });
    var t = way.totals;
    sumEl.textContent = "Raises " + money(t.proceeds) + ". Tax is " + money(Math.round(t.tax)) +
      (t.gains > 0 && t.losses > 0 ? ", because losses cancel " + (t.losses >= t.gains ? "the gains" : t.net < t.gains * 0.05 ? "nearly all of the gains" : "part of the gains") : "") +
      ", which leaves " + money(t.after) + " for the " + money(state.total) + " cost.";
  }
  function recommend() {
    if (!state || !state.ways.length || state.reason) return;
    errorEl.hidden = true;
    var current = state, ways = state.ways, total = state.total;
    ask({ step: "finance", product: state.product, change: state.change, plans: ways.map(function (w) {
      return { id: w.id, tax: w.totals.tax, stocks: PORTFOLIO.map(function (h, i) {
        return { name: h.name, price_check: LOOKS[h.view], share_sold: w.sold[i] / h.shares, sold_usd: w.sold[i] * h.price, gain_usd: w.sold[i] * (h.price - h.cost) };
      }) };
    }) }).then(function (r) {
      if (state !== current || state.total !== total) return;
      state.pick = r.choice;
      state.reason = r.reason;
      renderStocks();
    }).catch(function (err) { if (state === current) showError(err.message, recommend); });
  }

  // ---------- Hand over to the chat ----------
  $("p-discuss").addEventListener("click", function () {
    var context = [
      "We just planned an improvement to a product. Use it as context for my next questions.",
      "Product: " + state.product + ". Improvement: " + state.change + ".",
      "Estimated cost " + totalEl.textContent + ": " + state.lines.map(function (l) {
        return l.name + ", " + count(l.amount) + " " + plural(l.unit) + (l.who ? " of a " + l.who : "") + " x " + money(l.price);
      }).join("; ") + ". Day costs are US median pay plus benefits from the Bureau of Labor Statistics. The other numbers are estimates.",
      state.reason ? "Stock sale from a made-up portfolio: " + state.reason + " " + sumEl.textContent : "",
    ].filter(Boolean).join("\n");
    showTab(tabs[1]);
    document.dispatchEvent(new CustomEvent("orbit:discuss", { detail: {
      context: context,
      opener: "I have your plan for “" + state.change + "” in front of me. What would you like to know?",
    } }));
    $("panel-chat").scrollIntoView({ block: "center" });
  });
})();
