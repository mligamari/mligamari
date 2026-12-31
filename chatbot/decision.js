// Decision room: a visitor enters a product and an improvement. Orbit's server returns how four
// functions see it, plus starting numbers. This page does the math, then asks the server for
// a recommendation based on the results. Everything from the server is added as plain text.
(function () {
  "use strict";

  var API_URL = "https://orbit-chatbot-henna.vercel.app/api/decision";
  var TIMEOUT_MS = 30000;
  // The supply chain steps, in order. Costs are per unit sold, per month or one-time.
  var STEPS = { design: "Design and R&D", source: "Materials and vendors", make: "Production", store: "Storage and hosting", deliver: "Delivery", support: "Support and upkeep" };
  var FUNCTIONS = [["product", "Product"], ["supply_chain", "Supply chain"], ["operations", "Business operations"], ["finance", "Finance"]];
  var STANCE = { support: "In favor", concerned: "Has concerns", oppose: "Against" };
  var VERDICT = { go: "Go", test_first: "Test first", no_go: "No-go" };
  // Same limits as the server.
  var FIELDS = [
    { key: "units_per_month", label: function () { return "Volume per month"; }, min: 0, max: 1e9 },
    { key: "added_revenue_per_unit", label: function (u) { return "Extra revenue per " + u; }, min: -1e6, max: 1e6, usd: true },
  ];

  var $ = function (id) { return document.getElementById(id); };
  var form = $("decision-form"), productEl = $("d-product"), changeEl = $("d-change");
  var submitBtn = $("d-submit"), statusEl = $("d-status"), errorEl = $("d-error");
  var resultsEl = $("d-results"), viewsEl = $("d-views"), inputsEl = $("d-inputs");
  var outputsEl = $("d-outputs"), partsEl = $("d-parts"), assumptionsEl = $("d-assumptions"), callEl = $("d-call");

  var state = null; // { product, change, views, unit, rec, recNumbers }
  var pending = null;

  function el(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function bullets(items) {
    var ul = el("ul");
    items.forEach(function (t) { ul.appendChild(el("li", "", t)); });
    return ul;
  }

  // ---------- Tabs ----------
  var tabs = [$("tab-decision"), $("tab-chat")];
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
    if (!$("panel-decision").hidden) { e.preventDefault(); productEl.focus(); }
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
    Array.prototype.forEach.call(document.querySelectorAll("#d-examples button, #d-update"), function (b) { b.disabled = busy; });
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

  // ---------- Step 1: the four views ----------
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
    if (!submitBtn.disabled) analyze(productEl.value.trim(), changeEl.value.trim());
  });
  $("d-examples").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b || submitBtn.disabled) return;
    productEl.value = b.getAttribute("data-product");
    changeEl.value = b.getAttribute("data-change");
    form.requestSubmit();
  });

  function analyze(product, change) {
    state = null;
    resultsEl.hidden = true;
    callEl.hidden = true;
    OrbitFundStep.hide();
    errorEl.hidden = true;
    setBusy("Hearing from product, supply chain, operations and finance…");
    ask({ step: "analyze", product: product, change: change }).then(function (data) {
      state = { product: product, change: change, views: data.views, components: data.components, unit: data.unit, rec: null, recNumbers: null };
      renderViews();
      renderParts();
      renderInputs(data.numbers);
      assumptionsEl.textContent = "";
      data.assumptions.forEach(function (t) { assumptionsEl.appendChild(el("li", "", t)); });
      resultsEl.hidden = false;
      recommend();
    }).catch(function (err) {
      showError(err.message, function () { analyze(product, change); });
    });
  }

  function renderViews() {
    viewsEl.textContent = "";
    FUNCTIONS.forEach(function (f) {
      var v = state.views[f[0]];
      var card = el("article", "view");
      card.setAttribute("data-fn", f[0]);
      var top = el("div", "view-top");
      top.appendChild(el("span", "view-name", f[1]));
      top.appendChild(el("span", "badge " + v.stance, STANCE[v.stance]));
      card.appendChild(top);
      card.appendChild(el("h2", "", v.headline));
      card.appendChild(bullets(v.points));
      card.appendChild(el("p", "needs", "Before agreeing, it needs: " + v.needs));
      viewsEl.appendChild(card);
    });
  }

  // ---------- The cost breakdown ----------
  function partInput(part, key, label, usd) {
    var l = el("label", "field"), box = el("span", "money" + (usd ? " usd" : "")), i = el("input");
    l.appendChild(el("span", "", label));
    i.type = "number"; i.min = 0; i.max = 1e9; i.step = "any"; i.inputMode = "decimal";
    i.value = Math.round(part[key] * 1e6) / 1e6;
    i.setAttribute("aria-label", part.name + ": " + label);
    i.addEventListener("input", function () {
      var n = i.valueAsNumber, good = Number.isFinite(n) && n >= 0 && n <= 1e9;
      i.setAttribute("aria-invalid", good ? "false" : "true");
      part[key] = good ? n : NaN;
      updateMath();
    });
    box.appendChild(i);
    l.appendChild(box);
    return l;
  }
  function perText(per) { return per === "unit" ? "per " + state.unit : per === "month" ? "a month" : "one time"; }
  function renderParts() {
    partsEl.textContent = "";
    var step = null, group = null;
    state.components.forEach(function (c) {
      if (c.step !== step) {
        step = c.step;
        group = el("div", "step");
        group.setAttribute("data-step", step);
        group.appendChild(el("h3", "", STEPS[step]));
        partsEl.appendChild(group);
      }
      var row = el("div", "part");
      row.appendChild(el("div", "part-name", c.name));
      row.appendChild(partInput(c, "quantity", "Amount (" + c.measure + ")"));
      row.appendChild(partInput(c, "unit_cost", "Cost per " + c.measure, true));
      c.out = el("div", "part-total");
      row.appendChild(c.out);
      group.appendChild(row);
    });
  }
  function updateParts() {
    state.components.forEach(function (c) {
      var t = c.quantity * c.unit_cost;
      c.out.textContent = "";
      c.out.appendChild(el("strong", "", Number.isFinite(t) ? money(t, c.per === "unit") : "–"));
      c.out.appendChild(el("span", "", perText(c.per)));
    });
  }
  function addUp() {
    var t = { unit: 0, month: 0, once: 0 };
    state.components.forEach(function (c) { t[c.per] += c.quantity * c.unit_cost; });
    return t;
  }

  // ---------- The numbers: plain arithmetic, no AI ----------
  // Same formulas as finance() in the server's api/decision.js.
  function finance(n) {
    var margin = n.added_revenue_per_unit - n.added_cost_per_unit;
    var monthly = n.units_per_month * margin - n.added_fixed_cost_per_month;
    return {
      margin: margin,
      monthly: monthly,
      firstYear: monthly * 12 - n.upfront_cost,
      payback: monthly > 0 ? n.upfront_cost / monthly : null,
      breakEven: margin > 0 ? n.added_fixed_cost_per_month / margin : null,
    };
  }
  function money(x, cents) {
    // Software can cost a fraction of a cent per unit, so show enough digits to see it.
    var tiny = cents && x !== 0 && Math.abs(x) < 0.1;
    var s = Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: tiny ? 5 : cents ? 2 : 0 });
    return (x < 0 && Number(s.replace(/,/g, "")) !== 0 ? "−$" : "$") + s;
  }
  function paybackText(m) {
    if (m === null) return "Never at these numbers";
    if (m === 0) return "Right away";
    if (m < 1) return "Under a month";
    if (m >= 36) return (m / 12).toFixed(1) + " years";
    var r = Math.round(m * 10) / 10;
    return r + (r === 1 ? " month" : " months");
  }

  function renderInputs(numbers) {
    inputsEl.textContent = "";
    FIELDS.forEach(function (f) {
      var label = el("label", "field");
      label.appendChild(el("span", "", f.label(state.unit)));
      var box = el("span", "money" + (f.usd ? " usd" : ""));
      var input = el("input");
      input.type = "number";
      input.step = "any";
      input.min = f.min;
      input.max = f.max;
      input.inputMode = "decimal";
      input.id = "n-" + f.key;
      input.value = Math.round(numbers[f.key] * 100) / 100;
      input.addEventListener("input", updateMath);
      box.appendChild(input);
      label.appendChild(box);
      inputsEl.appendChild(label);
    });
    updateMath();
  }
  function readNumbers() {
    var out = {}, ok = true;
    FIELDS.forEach(function (f) {
      var input = $("n-" + f.key);
      var n = input.valueAsNumber;
      var good = Number.isFinite(n) && n >= f.min && n <= f.max;
      input.setAttribute("aria-invalid", good ? "false" : "true");
      if (good) out[f.key] = n; else ok = false;
    });
    var costs = addUp();
    // Rounded far below a cent, so tiny leftovers never show up but small unit costs still count.
    out.added_cost_per_unit = Math.round(costs.unit * 1e6) / 1e6;
    out.added_fixed_cost_per_month = Math.round(costs.month * 1e6) / 1e6;
    out.upfront_cost = Math.round(costs.once * 1e6) / 1e6;
    if (![out.added_cost_per_unit, out.added_fixed_cost_per_month, out.upfront_cost].every(Number.isFinite) ||
        out.added_cost_per_unit > 1e6 || out.added_fixed_cost_per_month > 1e10 || out.upfront_cost > 1e11) ok = false;
    return ok ? out : null;
  }
  // Spells out where the monthly running cost comes from, using the lines under "What it takes".
  function costWorking(n) {
    var names = function (per) {
      return state.components.filter(function (c) { return c.per === per && c.quantity * c.unit_cost > 0; }).map(function (c) { return c.name; }).join(", ");
    };
    var parts = [], unit = names("unit"), month = names("month");
    if (unit) parts.push(n.units_per_month.toLocaleString("en-US") + " × " + money(n.added_cost_per_unit, true) + " per " + state.unit + " (" + unit + ")");
    if (month) parts.push(money(n.added_fixed_cost_per_month) + " a month (" + month + ")");
    return parts.length ? "From “What it takes”: " + parts.join(", plus ") + "." : "No running costs under “What it takes”.";
  }
  function updateMath() {
    updateParts();
    var n = readNumbers();
    var r = n && finance(n);
    var sales = r && n.units_per_month * n.added_revenue_per_unit, costs = r && sales - r.monthly;
    $("d-plain").textContent = !r ? "Fill in every number to see the answer."
      : "At " + n.units_per_month.toLocaleString("en-US") + " a month, this brings in " + money(sales) + " and costs " + money(costs) + " to run. " +
        (r.monthly > 0 ? "That’s " + money(r.monthly) + " of extra profit a month" + (n.upfront_cost > 0 ? ", which earns back the " + money(n.upfront_cost) + " build cost in " + paybackText(r.payback).replace("Under", "under") + "." : ".")
          : r.monthly < 0 ? "It loses " + money(-r.monthly) + " a month, so it never earns back the cost to build it." : "It only breaks even, so it never earns back the cost to build it.");
    var rows = [
      ["Extra sales a month", r && money(sales), r && sales < 0],
      ["Running costs a month", r && money(costs), false, r && costWorking(n)],
      ["Extra profit a month", r && money(r.monthly), r && r.monthly < 0],
      ["One-time cost to build", r && money(n.upfront_cost), false],
      ["Volume needed to break even", r && (r.breakEven === null ? "No volume is enough" : Math.ceil(r.breakEven).toLocaleString("en-US") + " a month"), r && r.breakEven === null],
    ];
    outputsEl.textContent = "";
    rows.forEach(function (row) {
      var d = el("div");
      d.appendChild(el("dt", "", row[0]));
      d.appendChild(el("dd", row[2] ? "loss" : "", r ? row[1] : "–"));
      if (row[3]) d.appendChild(el("dd", "working", row[3]));
      outputsEl.appendChild(d);
    });
    if (state.rec) {
      markStale(n);
      if (n) OrbitFundStep.setBudget(n.upfront_cost);
    }
  }

  // ---------- Step 2: the recommendation ----------
  function recommend() {
    var n = readNumbers();
    if (!n) { setBusy(""); return; }
    errorEl.hidden = true;
    setBusy("Weighing the tradeoffs…");
    var current = state;
    ask({ step: "recommend", product: state.product, change: state.change, views: state.views, unit: state.unit, numbers: n,
      components: state.components.map(function (c) { return { name: c.name, step: c.step, per: c.per, quantity: c.quantity, measure: c.measure, unit_cost: c.unit_cost }; }) }).then(function (rec) {
      if (state !== current) return;
      state.rec = rec;
      state.recNumbers = n;
      renderCall();
      setBusy("");
      markStale(readNumbers());
    }).catch(function (err) { showError(err.message, recommend); });
  }
  function block(title, child) {
    var d = el("div");
    d.appendChild(el("h3", "", title));
    d.appendChild(child);
    return d;
  }
  function renderCall() {
    var r = state.rec;
    callEl.textContent = "";
    var top = el("div", "call-top");
    var h = el("h2", "", "Orbit’s recommendation");
    h.id = "call-h";
    top.appendChild(h);
    top.appendChild(el("span", "badge " + r.verdict, VERDICT[r.verdict]));
    callEl.appendChild(top);
    callEl.appendChild(el("p", "summary", r.summary));
    var grid = el("div", "call-grid");
    var tension = el("div");
    tension.appendChild(el("h3", "", "Where they conflict: " + r.tension.title));
    tension.appendChild(el("p", "", r.tension.explanation));
    grid.appendChild(tension);
    grid.appendChild(block("Why", bullets(r.reasons)));
    grid.appendChild(block("First step", el("p", "", r.first_step)));
    grid.appendChild(block("What would change this", bullets(r.would_change)));
    callEl.appendChild(grid);

    var actions = el("div", "call-actions");
    var stale = el("div", "stale", "You changed the numbers, so this recommendation is out of date.");
    stale.id = "d-stale";
    stale.hidden = true;
    var update = el("button", "small-btn", "Update the recommendation");
    update.type = "button";
    update.id = "d-update";
    update.hidden = true;
    update.addEventListener("click", recommend);
    var discuss = el("button", "small-btn", "Ask follow-up questions");
    discuss.type = "button";
    discuss.addEventListener("click", discussInChat);
    [stale, update, discuss].forEach(function (x) { actions.appendChild(x); });
    callEl.appendChild(actions);
    callEl.hidden = false;
    OrbitFundStep.show(state.recNumbers.upfront_cost);
  }
  function markStale(n) {
    var changed = !n || Object.keys(state.recNumbers).some(function (k) { return n[k] !== state.recNumbers[k]; });
    $("d-stale").hidden = !changed;
    $("d-update").hidden = !changed;
    $("d-update").disabled = !n || submitBtn.disabled;
  }

  function discussInChat() {
    var r = state.rec, f = finance(state.recNumbers);
    var context = [
      "We just reviewed an improvement to a product. Use it as context for my next questions.",
      "Product: " + state.product + ". Improvement: " + state.change + ".",
      FUNCTIONS.map(function (x) { var v = state.views[x[0]]; return x[1] + " (" + STANCE[v.stance] + "): " + v.headline + " Needs: " + v.needs; }).join("\n"),
      "Costs, which are assumptions: " + state.components.map(function (c) { return c.name + " (" + STEPS[c.step] + ") " + money(c.quantity * c.unit_cost, true) + " " + perText(c.per); }).join("; ") + ".",
      "Results at those assumptions: added profit per month " + money(f.monthly) + ", first year " + money(f.firstYear) + ", payback: " + paybackText(f.payback) + ".",
      "Main conflict: " + r.tension.title + ".",
      "Recommendation: " + VERDICT[r.verdict] + ". " + r.summary + " First step: " + r.first_step,
      OrbitFundStep.summary(),
    ].filter(Boolean).join("\n");
    showTab(tabs[1]);
    document.dispatchEvent(new CustomEvent("orbit:discuss", { detail: {
      context: context,
      opener: "I have the review of “" + state.change + "” in front of me. My call was **" + VERDICT[r.verdict] + "**. What would you like to dig into?",
    } }));
    $("panel-chat").scrollIntoView({ block: "center" });
  }
})();
