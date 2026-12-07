// Tax Filing Agent demo. Runs the agent's own Python code in the visitor's browser with
// Pyodide (Python compiled to WebAssembly). The spreadsheet is read, mapped, written and
// checked on this device; the page has no server to send it to, and its Content Security
// Policy only allows requests to this site and to the CDN that serves Pyodide.
//
// Everything that comes from a spreadsheet is put on the page as text, never as HTML.
"use strict";

const PYODIDE_VERSION = "0.29.5";          // keep in step with tools/build_engine.py
const PYODIDE_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const ENGINE_ZIP = "engine/taxfiling-web.zip";
const YEARS = [2025, 2026];

const $ = (id) => document.getElementById(id);
const state = { info: null, proposal: null, choices: {}, original: {}, box12: [], fileUrl: null };

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// Let the browser paint a status message before a few seconds of Python work.
const paint = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

// --- the engine -------------------------------------------------------------------------

let enginePromise = null;
let bridge = null;
let pyodide = null;

function engineStatus(kind, text) {
  const box = $("engine");
  box.className = `engine ${kind}`;
  $("engine-text").textContent = text;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("the download was blocked or failed"));
    document.head.append(s);
  });
}

function startEngine() {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    engineStatus("loading", "Downloading Python for your browser (about 12 MB, only the first time)...");
    if (typeof loadPyodide !== "function") await loadScript(PYODIDE_URL + "pyodide.js");
    pyodide = await loadPyodide({ indexURL: PYODIDE_URL, stdout: () => {}, stderr: () => {} });
    engineStatus("loading", "Loading the agent’s code...");
    const res = await fetch(ENGINE_ZIP);
    if (!res.ok) throw new Error(`the agent’s code did not download (${res.status})`);
    pyodide.unpackArchive(await res.arrayBuffer(), "zip", { extractDir: "/home/pyodide/agent" });
    pyodide.runPython("import sys; sys.path.insert(0, '/home/pyodide/agent'); import web_bridge");
    bridge = pyodide.pyimport("web_bridge");
    const version = pyodide.runPython("import sys; sys.version.split()[0]");
    engineStatus("ready", `Ready. The agent’s Python code is running inside your browser (Python ${version}).`);
    refreshBuild();
    return bridge;
  })().catch((e) => {
    enginePromise = null;
    engineStatus("failed", `The engine could not start: ${e.message}. Check your connection and refresh the page.`);
    throw e;
  });
  return enginePromise;
}

// Every bridge function answers with JSON: {ok, result} or {ok: false, error}.
function call(text) {
  const answer = JSON.parse(text);
  if (!answer.ok) throw new Error(answer.error);
  return answer.result;
}

// --- step 1 and 2: a workbook --------------------------------------------------------------

function showLoaded(text, kind) {
  const p = $("loaded");
  p.textContent = text;
  p.className = "loaded" + (kind === "bad" ? " callout bad" : "");
}

function markSample(path) {
  document.querySelectorAll("[data-sample]").forEach((b) => b.classList.toggle("chosen", b.dataset.sample === path));
}

async function openSample(path) {
  markSample(path);
  showLoaded("Opening the sample...");
  try {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`The sample did not download (${res.status}).`);
    await openBytes(new Uint8Array(await res.arrayBuffer()), path.split("/").pop());
  } catch (e) {
    showLoaded(e.message, "bad");
  }
}

async function openFile(file) {
  markSample(null);
  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    showLoaded("Please choose an Excel workbook (.xlsx).", "bad");
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    showLoaded("That file is larger than 10 MB; a W-2 workbook is much smaller.", "bad");
    return;
  }
  await openBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}

async function openBytes(bytes, name) {
  showLoaded("Waiting for the engine to start...");
  try {
    await startEngine();
  } catch (e) {
    showLoaded("The engine is not running, so the workbook can’t be read yet. Refresh the page to try again.", "bad");
    return;
  }
  showLoaded(`Reading ${name} in your browser and proposing a column mapping...`);
  await paint();
  let info, proposal;
  try {
    info = call(bridge.open_workbook(bytes, name));
    proposal = call(bridge.propose(info.session));
  } catch (e) {
    showLoaded(e.message, "bad");
    return;
  }
  state.info = info;
  state.proposal = proposal;
  state.choices = {};
  for (const [field, c] of Object.entries(proposal.columns)) if (c.column) state.choices[field] = c.column;
  state.original = { ...state.choices };
  state.box12 = proposal.box12;

  const cols = info.sheets.reduce((n, s) => n + s.columns.length, 0);
  showLoaded(`Read ${info.name}: ${info.sheets.length} sheet${info.sheets.length === 1 ? "" : "s"}, ${cols} named columns. ` +
    "The offline header rules proposed the mapping below.");
  $("payload").textContent = info.payload.user;
  $("payload-summary").textContent =
    `What an AI model would see: ${info.payload.characters.toLocaleString()} characters of headers and value shapes, ` +
    `checked against all ${info.payload.cells_checked.toLocaleString()} cells`;
  $("year").value = String(info.default_year);
  renderMapping();
  $("step3").classList.remove("hidden");
  $("step4").classList.remove("hidden");
  $("step5").classList.add("hidden");
  refreshBuild();
  $("step3").scrollIntoView({ behavior: "smooth", block: "start" });
}

// --- step 3: the mapping ---------------------------------------------------------------------

function sheetOf() {
  const id = state.proposal && state.proposal.sheet;
  return state.info.sheets.find((s) => s.id === id) || state.info.sheets[0];
}

function columnById(id) {
  for (const s of state.info.sheets) for (const c of s.columns) if (c.id === id) return c;
  return null;
}

function missingRequired() {
  return state.info.fields.filter((f) => f.required && !state.choices[f.key]).map((f) => f.key);
}

function renderMapping() {
  const p = state.proposal;
  const sheet = sheetOf();
  const body = $("map-body");
  body.replaceChildren();
  const showOptional = $("show-optional").checked;
  const used = new Set(Object.values(state.choices));
  // Fields that still need a person's choice go first, so they are seen without scrolling.
  const needsChoice = (f) => f.required && !state.original[f.key];
  const fields = [...state.info.fields.filter(needsChoice), ...state.info.fields.filter((f) => !needsChoice(f))];
  for (const f of fields) {
    const chosen = state.choices[f.key] || "";
    if (!f.required && !chosen && !state.original[f.key] && !showOptional) continue;
    const proposed = p.columns[f.key];
    const select = el("select", { "aria-label": `Column for ${f.description}`, onchange: (e) => {
      if (e.target.value) state.choices[f.key] = e.target.value; else delete state.choices[f.key];
      renderMapping();
      refreshBuild();
    } }, el("option", { value: "" }, f.required ? "Choose a column..." : "(not in this spreadsheet)"));
    for (const c of sheet.columns) {
      const label = `${c.letter}: ${c.header}` + (used.has(c.id) && c.id !== chosen ? "  (used)" : "");
      select.append(el("option", { value: c.id, selected: c.id === chosen }, label));
    }
    const col = columnById(chosen);
    let conf = null;
    if (chosen && chosen !== state.original[f.key]) conf = el("span", { class: "conf high" }, "you chose");
    else if (proposed && proposed.check && proposed.check !== "ok") conf = el("span", { class: "conf check", title: proposed.check }, "check this");
    else if (proposed) conf = el("span", { class: `conf ${proposed.confidence}`, title: proposed.reason || "" }, proposed.confidence);
    else if (f.required) conf = el("span", { class: "conf low" }, "your choice");
    const classes = [!chosen && f.required ? "missing" : "", chosen && chosen !== state.original[f.key] ? "changed" : ""];
    body.append(el("tr", { class: classes.join(" ").trim() || null },
      el("td", { class: "f" }, el("span", { class: "key" }, f.key), f.required ? el("span", { class: "req", title: "required" }, "*") : null,
        el("small", {}, f.description)),
      el("td", {}, select),
      el("td", { class: "shape-cell" }, el("span", { class: "shape" }, col ? col.shapes.slice(0, 2).join("  ") : "")),
      el("td", {}, conf)));
  }
  const missing = missingRequired();
  const m = $("missing");
  m.classList.toggle("hidden", missing.length === 0);
  m.textContent = missing.length
    ? `${missing.length} required field${missing.length === 1 ? "" : "s"} need${missing.length === 1 ? "s" : ""} a column: ${missing.join(", ")}. ` +
      "More than one column could fit, so the rules left the choice to you instead of guessing. " +
      "Pick one in the highlighted rows (hint: employee address state vs. the state where wages were earned)."
    : "";
  const b = $("box12");
  b.textContent = state.box12.length
    ? "Box 12 code and amount pairs: " + state.box12.map((pair) => {
      const c = columnById(pair.code), a = columnById(pair.amount);
      return `${c ? c.header : "?"} + ${a ? a.header : "?"}`;
    }).join("; ")
    : "";
}

// --- step 4: make the file -------------------------------------------------------------------

function chosenOutput() {
  const out = document.querySelector('input[name="output"]:checked');
  return out ? out.value : null;
}

function outputChanged() {
  $("quarter-label").classList.toggle("hidden", !["ui", "icesa"].includes(chosenOutput()));
  refreshBuild();
}

function refreshBuild() {
  if (!state.info) return;
  const missing = missingRequired();
  const ready = Boolean(bridge);
  $("build").disabled = !ready || missing.length > 0 || !chosenOutput();
  const s = $("build-status");
  s.classList.remove("err");
  s.textContent = !ready ? "Waiting for the engine..." : missing.length ? "Finish the column mapping first." : "";
}

async function build() {
  const output = chosenOutput();
  $("build").disabled = true;
  const s = $("build-status");
  s.classList.remove("err");
  s.textContent = "Reading every row, writing the file, then reading it back to check it...";
  await paint();
  let r;
  try {
    r = call(bridge.build(state.info.session, JSON.stringify({
      output, year: Number($("year").value), quarter: Number($("quarter").value),
      sheet: sheetOf().id, columns: state.choices, box12: state.box12,
    })));
  } catch (e) {
    s.textContent = e.message;
    s.classList.add("err");
    $("build").disabled = false;
    return;
  }
  s.textContent = "";
  $("build").disabled = false;
  renderResult(r);
  $("step5").classList.remove("hidden");
  $("step5").scrollIntoView({ behavior: "smooth", block: "start" });
}

// --- step 5: the checked file ----------------------------------------------------------------

const TOTALS = { total_box1_wages: "Box 1 wages", state_wages: "Virginia wages", state_tax: "Virginia tax withheld",
  ui_total_wages: "Total wages this quarter", ui_taxable_wages: "Taxable wages this quarter" };
const RECORDS = { RA: "submitter", RE: "employer", RW: "employee, federal", RS: "employee, state", RT: "totals", RF: "end of file",
  RO: "employee, optional", RU: "totals, optional",
  A: "submitter", B: "basic information", E: "employer", S: "employee", T: "employer totals and tax due", F: "end of file" };

// The writer's notes, grouped by what the agent did about them.
const FIX_GROUPS = [
  { test: /drops leading zeros/, title: "Leading zeros restored", why: "Stored as a number in Excel, so the zeros at the front were lost. Restored and flagged for a person to confirm." },
  { test: /punctuation removed/, title: "Punctuation removed from names", why: "State files expect names without punctuation." },
  { test: /longer than \d+ characters/, title: "Shortened to fit its field", why: "Cut at the field’s edge so nothing spills into the next field." },
];

function mark(ok) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "#fff");
  svg.setAttribute("stroke-width", "3");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ok ? "M5 12l5 5 9-10" : "M6 6l12 12M18 6L6 18");
  svg.append(path);
  return el("div", { class: "mark", "aria-hidden": "true" }, svg);
}

function plain(warning) {
  return warning.replace(/^WARNING:\s*/, "").replace(/^ERROR:\s*/, "");
}

function ruler(width) {
  let s = "";
  for (let i = 1; i <= width; i++) s += i % 10 === 0 ? String((i / 10) % 10) : i % 5 === 0 ? "+" : ".";
  return s;
}

function fileBlob(r) {
  const proxy = bridge.download(state.info.session, r.download);
  try {
    return new Blob([proxy.toJs()], { type: "text/plain" });
  } finally {
    if (proxy && proxy.destroy) proxy.destroy();
  }
}

function renderResult(r) {
  const box = $("result");
  box.replaceChildren();
  if (state.fileUrl) URL.revokeObjectURL(state.fileUrl);
  state.fileUrl = null;
  const ok = Boolean(r.check && r.check.ok && r.download);

  box.append(el("div", { class: `verdict ${ok ? "ok" : "bad"}` }, mark(ok),
    el("div", {}, el("strong", {}, ok ? "Round-trip check passed" : "No file made"),
      el("span", {}, ok
        ? `${r.file_name} was written, then read back and compared with the spreadsheet: ` +
          `${r.check.employees_compared} employees, ${r.check.fields_compared.toLocaleString()} fields, no differences.`
        : r.check ? "The file was written but did not match the spreadsheet when read back, so it is not offered."
          : "The spreadsheet has problems that stop the file from being written. They are listed below."))));

  if (r.provisional) {
    box.append(el("div", { class: "callout warn" }, "Provisional format. " + (r.provisional_note || "") +
      " This page never uploads anything."));
  }
  if (r.check) {
    const figures = el("div", { class: "figures" },
      el("div", { class: "figure" }, el("b", {}, r.employees), el("span", {}, "employees")),
      el("div", { class: "figure" }, el("b", {}, Object.values(r.check.records).reduce((a, b) => a + b, 0)),
        el("span", {}, "records: " + Object.entries(r.check.records).map(([k, v]) => `${k} ${v}`).join(", "))),
      Object.entries(TOTALS).filter(([k]) => k in r.check.totals).slice(0, 3).map(([k, label]) =>
        el("div", { class: "figure" }, el("b", {}, "$" + r.check.totals[k]), el("span", {}, label))));
    box.append(figures);
  }
  if (r.employed_12th) {
    box.append(el("p", { class: "muted" }, `Employees on the payroll on the 12th of each month in Q${r.quarter}: ` +
      `${r.employed_12th.join(", ")}.`));
  }
  if (ok) {
    state.fileUrl = URL.createObjectURL(fileBlob(r));
    box.append(el("div", { class: "save" },
      el("a", { class: "btn btn-primary", href: state.fileUrl, download: r.file_name }, `Download ${r.file_name}`),
      el("span", { class: "status" }, `${r.bytes.toLocaleString()} bytes, tax year ${r.year}. ` +
        "The file holds full SSNs, as the state requires; on this page they are made up.")));
  }

  const warnings = r.input_warnings.filter((w) => !w.includes("PROVISIONAL"));
  const groups = FIX_GROUPS.map((g) => ({ ...g, items: warnings.filter((w) => g.test.test(w)) })).filter((g) => g.items.length);
  const other = warnings.filter((w) => !FIX_GROUPS.some((g) => g.test.test(w)));
  if (groups.length || other.length) {
    box.append(el("h4", { class: "result-h" }, "What the agent fixed and flagged"),
      el("div", { class: "fixes" }, groups.map((g) => el("div", { class: "fix" },
        el("h4", {}, g.title, el("span", { class: "count" }, g.items.length)),
        el("p", { class: "muted" }, g.why),
        el("ul", {}, g.items.slice(0, 8).map((w) => el("li", {}, plain(w))),
          g.items.length > 8 ? el("li", { class: "muted" }, `...and ${g.items.length - 8} more`) : null))),
      other.length ? el("div", { class: "fix" }, el("h4", {}, "Other notes", el("span", { class: "count" }, other.length)),
        el("ul", {}, other.slice(0, 8).map((w) => el("li", {}, plain(w))))) : null));
  }

  const errors = [...r.input_errors, ...(r.check ? r.check.errors : [])];
  if (errors.length) {
    box.append(el("h4", { class: "result-h" }, "Problems"),
      el("ul", { class: "issues" }, errors.slice(0, 20).map((e) => el("li", {}, plain(e))),
        errors.length > 20 ? el("li", { class: "muted" }, `...and ${errors.length - 20} more`) : null));
  }

  if (ok && r.preview.length) {
    const names = {};
    for (const p of r.preview) names[p.record] = RECORDS[p.record] || p.name;
    const width = Math.max(...r.preview.map((p) => p.text.length));
    box.append(el("h4", { class: "result-h" }, "A look inside the file (SSNs masked here)"),
      el("p", { class: "muted" }, "Each line is one fixed-width record, with every field at an exact position. The first two records of each type: " +
        Object.entries(names).map(([k, v]) => `${k} ${v}`).join(", ") + ". Scroll sideways to see the whole line."),
      el("pre", {}, el("span", { class: "ruler" }, ruler(width)), "\n", r.preview.map((p) => p.text).join("\n")));
  }

  if (r.check && r.check.warnings.length) {
    box.append(el("details", { class: "more" }, el("summary", {}, `Notes from the round-trip checker (${r.check.warnings.length})`),
      el("ul", { class: "issues" }, r.check.warnings.slice(0, 12).map((w) => el("li", {}, plain(w))))));
  }
}

// --- page wiring -----------------------------------------------------------------------------

function init() {
  for (const y of YEARS) $("year").append(el("option", { value: y }, y));
  $("quarter").value = "4";

  const drop = $("drop");
  $("file").addEventListener("change", (e) => {
    if (e.target.files[0]) openFile(e.target.files[0]);
    e.target.value = "";
  });
  ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => e.dataTransfer.files[0] && openFile(e.dataTransfer.files[0]));
  document.querySelectorAll("[data-sample]").forEach((b) => b.addEventListener("click", () => openSample(b.dataset.sample)));
  document.querySelectorAll('input[name="output"]').forEach((r) => r.addEventListener("change", outputChanged));
  $("show-optional").addEventListener("change", renderMapping);
  $("build").addEventListener("click", build);

  // Start the engine when the demo comes near the screen, so it is usually ready on arrival.
  const tryIt = $("try");
  if ("IntersectionObserver" in window) {
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { obs.disconnect(); startEngine().catch(() => {}); }
    }, { rootMargin: "600px 0px" });
    obs.observe(tryIt);
  } else {
    startEngine().catch(() => {});
  }

  // Highlight the section link for the part of the page in view.
  const links = document.querySelectorAll(".subnav-bar a.link");
  if ("IntersectionObserver" in window && links.length) {
    const byId = {};
    links.forEach((a) => { byId[a.getAttribute("href").slice(1)] = a; });
    const spy = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        links.forEach((a) => { a.classList.remove("active"); a.removeAttribute("aria-current"); });
        const a = byId[e.target.id];
        if (a) { a.classList.add("active"); a.setAttribute("aria-current", "true"); }
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    Object.keys(byId).forEach((id) => { const s = document.getElementById(id); if (s) spy.observe(s); });
  }
}

init();
