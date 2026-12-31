// The Decision room's last step: pay the project's upfront cost by selling stock.
// Orbit's server only turns a typed note into table rows. The mix comes from funding.js.
(function () {
  "use strict";

  var API_URL = "https://orbit-chatbot-henna.vercel.app/api/decision";
  var TIMEOUT_MS = 30000;
  var VIEWS = [["expensive", "Expensive"], ["fair", "Fair"], ["cheap", "Cheap"]];
  var COLUMNS = [["shares", "Shares held"], ["cost", "Price paid"], ["price", "Price now"]];
  var SAMPLE = [
    { ticker: "DEMO-A", shares: 400, cost: 60, price: 150, view: "expensive" },
    { ticker: "DEMO-B", shares: 600, cost: 95, price: 70, view: "cheap" },
    { ticker: "DEMO-C", shares: 500, cost: 80, price: 100, view: "fair" },
    { ticker: "DEMO-D", shares: 300, cost: 130, price: 110, view: "fair" },
  ];

  var $ = function (id) { return document.getElementById(id); };
  var card = $("fund"), queryEl = $("f-query"), readBtn = $("f-read"), statusEl = $("f-status");
  var tableEl = $("f-table"), rowsEl = $("f-rows"), addBtn = $("f-add");
  var budgetEl = $("f-budget"), rateEl = $("f-rate"), resultEl = $("f-result");
  var budgetTouched = false, last = "", request = 0;

  function el(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function say(text, bad) {
    statusEl.textContent = text;
    statusEl.classList.toggle("bad", !!bad);
  }
  function money(x) {
    var r = Math.round(x);
    return (r < 0 ? "−$" : "$") + Math.abs(r).toLocaleString("en-US");
  }
  function count(x) { return x.toLocaleString("en-US", { maximumFractionDigits: 4 }); }

  // ---------- The table ----------
  function field(label, control, usd) {
    var l = el("label", "field");
    l.appendChild(el("span", "", label));
    if (usd) { var m = el("span", "money usd"); m.appendChild(control); l.appendChild(m); } else l.appendChild(control);
    return l;
  }
  function addRow(h) {
    var row = el("div", "row");
    var t = el("input");
    t.type = "text"; t.maxLength = 10; t.autocomplete = "off"; t.value = h.ticker || "";
    t.setAttribute("data-key", "ticker");
    row.appendChild(field("Ticker", t));
    COLUMNS.forEach(function (c) {
      var i = el("input");
      i.type = "number"; i.min = 0; i.step = "any"; i.inputMode = "decimal";
      i.value = h[c[0]] === null || h[c[0]] === undefined ? "" : h[c[0]];
      i.setAttribute("data-key", c[0]);
      row.appendChild(field(c[1], i, c[0] !== "shares"));
    });
    var s = el("select");
    s.setAttribute("data-key", "view");
    VIEWS.forEach(function (v) { var o = el("option", "", v[1]); o.value = v[0]; s.appendChild(o); });
    s.value = h.view || "fair";
    row.appendChild(field("Price looks", s));
    var x = el("button", "remove", "×");
    x.type = "button";
    x.setAttribute("aria-label", "Remove this stock");
    x.addEventListener("click", function () { row.remove(); update(); addBtn.focus(); });
    row.appendChild(x);
    rowsEl.appendChild(row);
    return t;
  }
  function fill(holdings) {
    rowsEl.textContent = "";
    holdings.forEach(addRow);
    tableEl.hidden = false;
    update();
  }
  rowsEl.addEventListener("input", update);
  addBtn.addEventListener("click", function () { var t = addRow({}); update(); t.focus(); });
  budgetEl.addEventListener("input", function () { budgetTouched = true; update(); });
  rateEl.addEventListener("input", update);
  Array.prototype.forEach.call(document.querySelectorAll('input[name="goal"]'), function (r) { r.addEventListener("change", update); });

  function check(input, good) {
    // An empty box isn't marked as wrong, only as still needed (see update).
    input.setAttribute("aria-invalid", !good && input.value !== "" ? "true" : "false");
    return good;
  }
  function read() {
    var ok = true, holdings = [];
    Array.prototype.forEach.call(rowsEl.children, function (row) {
      var h = {};
      Array.prototype.forEach.call(row.querySelectorAll("[data-key]"), function (i) {
        var key = i.getAttribute("data-key");
        if (key === "view") { h.view = i.value; return; }
        if (key === "ticker") { h.ticker = i.value.trim().toUpperCase() || "Unnamed"; return; }
        var n = i.valueAsNumber;
        if (!check(i, Number.isFinite(n) && n <= 1e9 && (key === "cost" ? n >= 0 : n > 0))) ok = false;
        h[key] = n;
      });
      holdings.push(h);
    });
    return ok && holdings.length ? holdings : null;
  }

  // ---------- The answer ----------
  function update() {
    addBtn.hidden = rowsEl.children.length >= OrbitFunding.MAX_HOLDINGS;
    resultEl.textContent = "";
    last = "";
    var holdings = read();
    var budget = budgetEl.valueAsNumber, rate = rateEl.valueAsNumber;
    var okBudget = check(budgetEl, budget > 0 && budget <= 1e11);
    var okRate = check(rateEl, rate >= 0 && rate <= 60);
    if (!holdings || !okBudget || !okRate) {
      resultEl.appendChild(el("p", "muted", rowsEl.children.length ? "Fill in every box to see the mix." : "Add at least one stock."));
      return;
    }
    var goal = Number(document.querySelector('input[name="goal"]:checked').value);
    var p = OrbitFunding.plan(holdings, budget, rate / 100, goal);
    var box = el("div", "answer" + (p.sold ? "" : " short"));
    resultEl.appendChild(box);
    if (!p.sold) {
      last = "Funding: selling every listed share raises " + money(p.max) + " after tax, which is short of the " + money(budget) + " budget.";
      box.appendChild(el("p", "lead-line", "Selling everything raises " + money(p.max) + " after tax, which is " + money(Math.ceil(p.shortfall)) + " short. Add stocks or lower the budget."));
      return;
    }
    var t = p.totals, saved = Math.round(p.even.totals.tax) - Math.round(t.tax);
    box.appendChild(el("p", "lead-line", "Sell " + money(t.proceeds) + " of stock, pay " + money(t.tax) + " in tax and keep " + money(t.after) + "."));

    var table = el("table"), head = el("tr"), body = el("tbody");
    ["Stock", "Shares to sell", "Cash raised", "Gain or loss"].forEach(function (x) { var th = el("th", "", x); th.scope = "col"; head.appendChild(th); });
    var thead = el("thead"); thead.appendChild(head); table.appendChild(thead);
    holdings.forEach(function (h, i) {
      var tr = el("tr"), name = el("th", "", h.ticker), n = p.sold[i], g = n * (h.price - h.cost);
      name.scope = "row";
      tr.appendChild(name);
      var sell = el("td", "", count(n) + " of " + count(h.shares));
      var bar = el("progress", "bar");
      bar.max = h.shares; bar.value = n; bar.setAttribute("aria-hidden", "true");
      sell.appendChild(bar);
      tr.appendChild(sell);
      tr.appendChild(el("td", "", money(n * h.price)));
      tr.appendChild(el("td", g < 0 ? "loss" : "", money(g)));
      body.appendChild(tr);
    });
    table.appendChild(body);
    box.appendChild(table);

    var gains = Math.round(t.gains), losses = Math.round(t.losses);
    var why = gains && losses
      ? money(losses) + " of losses offsets " + (losses >= gains ? "all " : "part of the ") + money(gains) + (losses >= gains ? " of gains. " : " in gains. ")
      : gains ? "There are no losses here to offset the gains. " : losses ? "These sales are all losses, so no tax is due. " : "";
    var versus = saved > 0 ? "Selling an equal slice of every stock would cost " + money(saved) + " more in tax."
      : saved < 0 ? "Following your price views costs " + money(-saved) + " more in tax than selling an equal slice of every stock."
      : "Selling an equal slice of every stock would cost the same tax.";
    box.appendChild(el("p", "compare", why + versus));

    last = "Funding by selling stock, calculated by code (goal: " + ["lowest tax", "balance of tax and price views", "the visitor's price views"][goal * 2] + "): " +
      holdings.map(function (h, i) { return p.sold[i] ? count(p.sold[i]) + " of " + count(h.shares) + " " + h.ticker : null; }).filter(Boolean).join(", ") +
      ". Raises " + money(t.proceeds) + ", tax " + money(t.tax) + ", keeps " + money(t.after) + ". Which stocks look expensive or cheap is the visitor's opinion.";
  }

  // ---------- Reading a typed note ----------
  $("f-sample").addEventListener("click", function () {
    request++;
    readBtn.disabled = false;
    say("");
    fill(SAMPLE);
  });
  $("f-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var query = queryEl.value.trim();
    if (!query) { say("Name the stocks the company could sell.", true); queryEl.focus(); return; }
    if (readBtn.disabled) return;
    var id = ++request, controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
    readBtn.disabled = true;
    say("Reading your note…");
    fetch(API_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step: "holdings", query: query }), signal: controller.signal,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (d) {
        if (!res.ok) throw new Error(d.error || "Something went wrong (HTTP " + res.status + ").");
        return d;
      });
    }).then(function (d) {
      if (id !== request) return;
      if (!d.holdings.length) { say("Orbit couldn’t find any stocks in that. Name each one, or fill in the table yourself.", true); if (tableEl.hidden) fill([{}]); return; }
      if (d.budget) { budgetEl.value = d.budget; budgetTouched = true; }
      fill(d.holdings);
      var missing = d.holdings.some(function (h) { return h.shares === null || h.cost === null || h.price === null; });
      say(missing ? "Orbit filled in what you typed. Add the missing numbers, because it won’t guess prices." : "Check that the table matches what you meant.");
    }).catch(function (err) {
      if (id !== request) return;
      say(err.name === "AbortError" ? "Orbit took too long to answer. Please try again."
        : err.name === "TypeError" ? "Couldn’t reach Orbit’s server. Check your connection and try again." : err.message, true);
    }).finally(function () {
      clearTimeout(timer);
      if (id === request) readBtn.disabled = false;
    });
  });

  window.OrbitFundStep = {
    show: function (budget) { this.setBudget(budget); card.hidden = false; },
    hide: function () { card.hidden = true; budgetTouched = false; request++; readBtn.disabled = false; say(""); last = ""; },
    // Follows the project's upfront cost until the visitor types a budget of their own.
    setBudget: function (budget) {
      if (budgetTouched) return;
      budgetEl.value = budget > 0 ? budget : "";
      if (!tableEl.hidden) update();
    },
    summary: function () { return card.hidden || tableEl.hidden ? "" : last; },
  };
})();
