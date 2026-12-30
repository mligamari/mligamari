// Decision room: a visitor enters a company and a change. Orbit's server returns how four
// functions see it, plus starting numbers. This page does the math, then asks the server for
// a recommendation based on the results. Everything from the server is added as plain text.
(function () {
  "use strict";

  var API_URL = "https://orbit-chatbot-henna.vercel.app/api/decision";
  var TIMEOUT_MS = 30000;
  var FUNCTIONS = [["product", "Product"], ["supply_chain", "Supply chain"], ["operations", "Business operations"], ["finance", "Finance"]];
  var STANCE = { support: "In favor", concerned: "Has concerns", oppose: "Against" };
  var VERDICT = { go: "Go", test_first: "Test first", no_go: "No-go" };
  // Same limits as the server.
  var FIELDS = [
    { key: "units_per_month", label: function () { return "Volume per month"; }, min: 0, max: 1e9 },
    { key: "added_revenue_per_unit", label: function (u) { return "Added revenue per " + u; }, min: -1e6, max: 1e6, usd: true },
    { key: "added_cost_per_unit", label: function (u) { return "Added cost per " + u; }, min: -1e6, max: 1e6, usd: true },
    { key: "added_fixed_cost_per_month", label: function () { return "Added fixed cost per month"; }, min: 0, max: 1e10, usd: true },
    { key: "upfront_cost", label: function () { return "Upfront cost"; }, min: 0, max: 1e11, usd: true },
  ];

  var $ = function (id) { return document.getElementById(id); };
  var form = $("decision-form"), companyEl = $("d-company"), changeEl = $("d-change");
  var submitBtn = $("d-submit"), statusEl = $("d-status"), errorEl = $("d-error");
  var resultsEl = $("d-results"), viewsEl = $("d-views"), inputsEl = $("d-inputs");
  var outputsEl = $("d-outputs"), assumptionsEl = $("d-assumptions"), callEl = $("d-call");

  var state = null; // { company, change, views, unit, rec, recNumbers }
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
    if (!$("panel-decision").hidden) { e.preventDefault(); companyEl.focus(); }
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
    var missing = [companyEl, changeEl].filter(function (i) {
      var bad = !i.value.trim();
      i.setAttribute("aria-invalid", bad ? "true" : "false");
      return bad;
    });
    if (missing.length) {
      statusEl.textContent = "Enter a company and the change it’s considering.";
      missing[0].focus();
      return;
    }
    if (!submitBtn.disabled) analyze(companyEl.value.trim(), changeEl.value.trim());
  });
  $("d-examples").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b || submitBtn.disabled) return;
    companyEl.value = b.getAttribute("data-company");
    changeEl.value = b.getAttribute("data-change");
    form.requestSubmit();
  });

  function analyze(company, change) {
    state = null;
    resultsEl.hidden = true;
    callEl.hidden = true;
    errorEl.hidden = true;
    setBusy("Hearing from product, supply chain, operations and finance…");
    ask({ step: "analyze", company: company, change: change }).then(function (data) {
      state = { company: company, change: change, views: data.views, unit: data.unit, rec: null, recNumbers: null };
      renderViews();
      renderInputs(data.numbers);
      assumptionsEl.textContent = "";
      data.assumptions.forEach(function (t) { assumptionsEl.appendChild(el("li", "", t)); });
      resultsEl.hidden = false;
      recommend();
    }).catch(function (err) {
      showError(err.message, function () { analyze(company, change); });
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
    var s = Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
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
    return ok ? out : null;
  }
  function updateMath() {
    var n = readNumbers();
    var r = n && finance(n);
    var rows = [
      ["Added profit per " + state.unit, r && money(r.margin, true), r && r.margin < 0],
      ["Added profit per month", r && money(r.monthly), r && r.monthly < 0],
      ["First year, after upfront cost", r && money(r.firstYear), r && r.firstYear < 0],
      ["Time to earn back the upfront cost", r && paybackText(r.payback), r && r.payback === null],
      ["Volume needed to break even", r && (r.breakEven === null ? "None is enough" : Math.ceil(r.breakEven).toLocaleString("en-US") + " a month"), r && r.breakEven === null],
    ];
    outputsEl.textContent = "";
    rows.forEach(function (row) {
      var d = el("div");
      d.appendChild(el("dt", "", row[0]));
      d.appendChild(el("dd", row[2] ? "loss" : "", r ? row[1] : "–"));
      outputsEl.appendChild(d);
    });
    if (state.rec) markStale(n);
  }

  // ---------- Step 2: the recommendation ----------
  function recommend() {
    var n = readNumbers();
    if (!n) { setBusy(""); return; }
    errorEl.hidden = true;
    setBusy("Weighing the tradeoffs…");
    var current = state;
    ask({ step: "recommend", company: state.company, change: state.change, views: state.views, unit: state.unit, numbers: n }).then(function (rec) {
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
  }
  function markStale(n) {
    var changed = !n || FIELDS.some(function (f) { return n[f.key] !== state.recNumbers[f.key]; });
    $("d-stale").hidden = !changed;
    $("d-update").hidden = !changed;
    $("d-update").disabled = !n || submitBtn.disabled;
  }

  function discussInChat() {
    var r = state.rec, f = finance(state.recNumbers);
    var context = [
      "We just ran a leadership meeting on a business decision. Use it as context for my next questions.",
      "Company: " + state.company + ". Change: " + state.change + ".",
      FUNCTIONS.map(function (x) { var v = state.views[x[0]]; return x[1] + " (" + STANCE[v.stance] + "): " + v.headline + " Needs: " + v.needs; }).join("\n"),
      "Numbers, which are assumptions: added profit per month " + money(f.monthly) + ", first year " + money(f.firstYear) + ", payback: " + paybackText(f.payback) + ".",
      "Main conflict: " + r.tension.title + ".",
      "Recommendation: " + VERDICT[r.verdict] + ". " + r.summary + " First step: " + r.first_step,
    ].join("\n");
    showTab(tabs[1]);
    document.dispatchEvent(new CustomEvent("orbit:discuss", { detail: {
      context: context,
      opener: "I have the meeting on “" + state.change + "” in front of me. My call was **" + VERDICT[r.verdict] + "**. What would you like to dig into?",
    } }));
    $("panel-chat").scrollIntoView({ block: "center" });
  }
})();
