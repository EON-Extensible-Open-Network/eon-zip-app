// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 EON contributors
//
// EON Zip's interface. It has no network of its own and never holds a path:
// the host hands it names, sizes and entry numbers, and it asks for everything
// else by number. Names from archives enter the page only through textContent.

"use strict";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const appWindow = window.__TAURI__.window.getCurrentWindow();
const $ = (id) => document.getElementById(id);

const LEVELS = ["store", "fastest", "fast", "normal", "maximum", "ultra"];
const FORMATS = { eonz: "eonz", "7z": "sevenz", zip: "zip", tarxz: "tarxz", tarzst: "tarzst" };
const ALGOS = ["crc32", "md5", "sha1", "sha256", "sha512", "blake3", "xxh64"];
const ALGO_NAMES = { crc32: "CRC-32", md5: "MD5", sha1: "SHA-1", sha256: "SHA-256", sha512: "SHA-512", blake3: "BLAKE3", xxh64: "XXH64" };
const KIND = [
  ["image", ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "heic", "avif", "tif", "tiff", "ico"]],
  ["video", ["mp4", "mkv", "webm", "mov", "avi", "wmv", "m4v"]],
  ["audio", ["mp3", "flac", "wav", "ogg", "opus", "m4a", "aac", "wma"]],
  ["archive", ["eonz", "zip", "7z", "rar", "tar", "gz", "xz", "bz2", "zst", "tgz", "iso"]],
  ["program", ["exe", "msi", "bat", "cmd", "ps1", "vbs", "js", "jar", "dll", "scr", "lnk", "sh", "app", "apk", "dmg"]],
  ["text", ["txt", "md", "json", "xml", "csv", "log", "ini", "yml", "yaml", "toml", "html", "css", "rs", "py", "c", "h", "cpp", "java", "go", "ts"]],
];
const KIND_ICON = { folder: "folder", image: "image", video: "film", audio: "music", archive: "archive", program: "triangle-alert", text: "file-text", file: "file" };

let strings = {};
let lang = "en";
let boot = null;
let archive = null;      // the archive view from the host
let tree = null;         // folder path -> { folders: Map(name -> path), files: [entry] }
let folder = "";         // the folder shown, "" for the top
let shown = [];          // the rows shown: { kind: "up" | "folder" | "file", ... }
let selected = new Set(); // keys of selected rows ("f:path" or "e:index")
let anchor = null;       // for Shift-selection
let sources = null;
let running = null;      // { op, area } while something runs
let afterPassword = null; // what to do once a password is given

// ---- text and numbers ------------------------------------------------------------------

function t(key, vars = {}) {
  let text = strings[key] ?? key;
  for (const [n, v] of Object.entries(vars)) text = text.replaceAll(`{${n}}`, String(v));
  return text;
}
const num = (v, d = 0) => new Intl.NumberFormat(lang, { maximumFractionDigits: d }).format(v);
function size(bytes) {
  if (bytes == null) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${num(v, i === 0 || v >= 100 ? 0 : 1)} ${units[i]}`;
}
const when = (secs) => (secs ? new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(secs * 1000)) : "");
const reason = (e) => (e && e.code ? t(`error.${e.code}`) : (e && e.message) || String(e));

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `icons.svg#i-${name}`);
  svg.append(use);
  return svg;
}
function announce(text) {
  $("announcer").textContent = "";
  window.setTimeout(() => { $("announcer").textContent = text; }, 30);
}
function toast(title, body = "", tone = "", action = null) {
  const node = el("div", { class: `toast ${tone}`, role: "status" }, el("strong", { text: title }), body ? el("span", { class: "muted", text: body }) : null);
  if (action) node.append(el("div", { class: "toast-actions" }, el("button", { type: "button", class: "secondary", text: action.label, onclick: () => { action.run(); node.remove(); } })));
  $("toasts").append(node);
  window.setTimeout(() => node.remove(), action ? 9000 : 5200);
}
function kindOf(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  for (const [k, list] of KIND) if (list.includes(ext)) return k;
  return "file";
}
function applyStrings() {
  document.documentElement.lang = lang;
  for (const n of document.querySelectorAll("[data-i18n]")) n.textContent = t(n.dataset.i18n);
  for (const n of document.querySelectorAll("[data-i18n-label]")) n.setAttribute("aria-label", t(n.dataset.i18nLabel));
  for (const n of document.querySelectorAll("[data-i18n-placeholder]")) n.setAttribute("placeholder", t(n.dataset.i18nPlaceholder));
  $("sources").dataset.empty = t("maker.empty");
}
function applyTheme(theme) {
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = theme === "light" || theme === "dark" ? theme : dark ? "dark" : "light";
}
async function loadStrings() {
  lang = (boot.language || navigator.language || "en").startsWith("tr") ? "tr" : "en";
  strings = await invoke("strings", { language: lang });
  applyStrings();
}

// ---- the archive as folders -----------------------------------------------------------------

function buildTree(entries) {
  const folders = new Map([["", { folders: new Map(), files: [] }]]);
  const ensure = (path) => {
    if (folders.has(path)) return folders.get(path);
    const node = { folders: new Map(), files: [] };
    folders.set(path, node);
    const cut = path.lastIndexOf("/");
    const parent = cut < 0 ? "" : path.slice(0, cut);
    ensure(parent).folders.set(path.slice(cut + 1), path);
    return node;
  };
  for (const e of entries) {
    const name = e.name.replace(/\/+$/, "");
    if (!name) continue;
    if (e.is_dir) { ensure(name); continue; }
    const cut = name.lastIndexOf("/");
    ensure(cut < 0 ? "" : name.slice(0, cut)).files.push(e);
  }
  return folders;
}

/// Every entry index under a folder, for "extract selected".
function indicesUnder(path) {
  const prefix = `${path}/`;
  return archive.entries.filter((e) => e.name === path || e.name === prefix || e.name.startsWith(prefix)).map((e) => e.index);
}
function folderSize(path) {
  const prefix = `${path}/`;
  let bytes = 0;
  let count = 0;
  for (const e of archive.entries) if (!e.is_dir && e.name.startsWith(prefix)) { bytes += e.size; count++; }
  return { bytes, count };
}
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

// ---- the browser -------------------------------------------------------------------------------

function fold(e) {
  if (e.packed == null || !e.size) return el("span", { class: "fold" }, "—");
  const ratio = Math.min(1, e.packed / e.size);
  const stored = ratio > 0.98;
  const bar = el("span", { class: "fold-bar" });
  bar.style.setProperty("--packed", `${Math.max(2, ratio * 100)}%`);
  const words = stored ? t("fold.stored") : t("fold.smaller", { p: num((1 - ratio) * 100) });
  return el("span", { class: `fold${stored ? " stored" : ratio < 0.5 ? " good" : ""}` }, bar, words);
}

function rowsFor() {
  const q = $("find").value.trim().toLocaleLowerCase(lang);
  if (q) {
    return archive.entries
      .filter((e) => !e.is_dir && e.name.toLocaleLowerCase(lang).includes(q))
      .slice(0, 2000)
      .map((e) => ({ kind: "file", key: `e:${e.index}`, entry: e, label: e.name }));
  }
  const node = tree.get(folder) || { folders: new Map(), files: [] };
  const out = [];
  if (folder) out.push({ kind: "up", key: "up", label: ".." });
  const names = [...node.folders.keys()].sort((a, b) => a.localeCompare(b, lang));
  for (const n of names) out.push({ kind: "folder", key: `f:${node.folders.get(n)}`, path: node.folders.get(n), label: n });
  const files = [...node.files].sort((a, b) => baseName(a.name).localeCompare(baseName(b.name), lang));
  for (const e of files) out.push({ kind: "file", key: `e:${e.index}`, entry: e, label: baseName(e.name) });
  return out;
}

function rowNode(r, i) {
  const kind = r.kind === "file" ? kindOf(r.label) : "folder";
  const name = el("span", { class: "name", "data-kind": kind }, icon(r.kind === "up" ? "arrow-up" : KIND_ICON[kind] || "file"), el("span", { text: r.label }));
  let sizeText = "";
  let foldNode = el("span");
  let whenText = "";
  if (r.kind === "file") {
    sizeText = size(r.entry.size);
    foldNode = fold(r.entry);
    whenText = when(r.entry.modified_secs);
    if (r.entry.encrypted) {
      const lock = icon("lock");
      lock.setAttribute("class", "icon badge-lock");
      name.append(lock);
    }
  } else if (r.kind === "folder") {
    const s = folderSize(r.path);
    sizeText = size(s.bytes);
    foldNode = el("span", { class: "fold", text: t("folder.items", { n: num(s.count) }) });
  }
  const on = selected.has(r.key);
  const li = el("li", {
    class: `row${r.kind === "up" ? " up" : ""}`,
    role: "option",
    tabindex: "-1",
    "aria-selected": on ? "true" : "false",
    "data-i": String(i),
  }, name, el("span", { class: "size", text: sizeText }), foldNode, el("span", { class: "when", text: whenText }));
  li.addEventListener("click", (e) => clickRow(i, e));
  li.addEventListener("dblclick", () => activate(i));
  return li;
}

function renderBrowser(focusIndex = null) {
  shown = rowsFor();
  const list = $("rows");
  if (!shown.length) {
    list.replaceChildren(el("li", { class: "empty-find", role: "presentation", text: t("browser.nothing") }));
  } else {
    list.replaceChildren(...shown.map(rowNode));
  }
  // The breadcrumb: the archive, then each folder.
  const crumbs = [{ label: archive.name, path: "" }];
  if (folder) {
    let acc = "";
    for (const part of folder.split("/")) { acc = acc ? `${acc}/${part}` : part; crumbs.push({ label: part, path: acc }); }
  }
  $("crumb-list").replaceChildren(...crumbs.map((c, i) => el("li", {},
    i ? icon("chevron-right") : null,
    el("button", { type: "button", "aria-current": i === crumbs.length - 1 ? "location" : null, text: c.label, onclick: () => go(c.path) }))));
  const rows = list.querySelectorAll(".row");
  const target = focusIndex != null ? rows[Math.min(focusIndex, rows.length - 1)] : null;
  rows.forEach((r) => { r.tabIndex = -1; });
  (target || rows[0])?.setAttribute("tabindex", "0");
  if (target) target.focus();
  renderFoot();
}

function renderFoot() {
  const n = selected.size;
  $("selection-text").textContent = n ? t("browser.selected", { n: num(n) }) : t("browser.count", { files: num(archive.files), size: size(archive.size) });
  $("extract-selected").hidden = n === 0;
}

function go(path) {
  folder = path;
  selected.clear();
  anchor = null;
  $("find").value = "";
  renderBrowser(0);
  renderDeck();
}

function activate(i) {
  const r = shown[i];
  if (!r) return;
  if (r.kind === "up") go(folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "");
  else if (r.kind === "folder") go(r.path);
}

function clickRow(i, e) {
  const r = shown[i];
  if (!r || r.kind === "up") { if (r) activate(i); return; }
  if (e.shiftKey && anchor != null) {
    const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
    if (!e.ctrlKey) selected.clear();
    for (let k = a; k <= b; k++) if (shown[k].kind !== "up") selected.add(shown[k].key);
  } else if (e.ctrlKey || e.metaKey) {
    if (selected.has(r.key)) selected.delete(r.key); else selected.add(r.key);
    anchor = i;
  } else {
    selected = new Set([r.key]);
    anchor = i;
  }
  markSelection(i);
  renderDeck();
}

function markSelection(focusIndex) {
  const rows = $("rows").querySelectorAll(".row");
  rows.forEach((row, k) => {
    const r = shown[k];
    row.setAttribute("aria-selected", r && selected.has(r.key) ? "true" : "false");
    row.tabIndex = k === focusIndex ? 0 : -1;
  });
  rows[focusIndex]?.focus();
  renderFoot();
}

function onRowsKey(e) {
  if (!shown.length) return;
  const rows = [...$("rows").querySelectorAll(".row")];
  let i = Math.max(0, rows.indexOf(document.activeElement));
  const move = (to) => {
    to = Math.max(0, Math.min(shown.length - 1, to));
    if (e.shiftKey && anchor != null) {
      selected.clear();
      for (let k = Math.min(anchor, to); k <= Math.max(anchor, to); k++) if (shown[k].kind !== "up") selected.add(shown[k].key);
    } else if (!e.ctrlKey) {
      selected = shown[to].kind === "up" ? new Set() : new Set([shown[to].key]);
      anchor = to;
    }
    markSelection(to);
    renderDeck();
  };
  if (e.key === "ArrowDown") { e.preventDefault(); move(i + 1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); move(i - 1); }
  else if (e.key === "Home") { e.preventDefault(); move(0); }
  else if (e.key === "End") { e.preventDefault(); move(shown.length - 1); }
  else if (e.key === "Enter") { e.preventDefault(); activate(i); }
  else if (e.key === "Backspace" && folder) { e.preventDefault(); go(folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : ""); }
  else if (e.key === " ") {
    e.preventDefault();
    const r = shown[i];
    if (r.kind !== "up") { if (selected.has(r.key)) selected.delete(r.key); else selected.add(r.key); anchor = i; markSelection(i); renderDeck(); }
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
    e.preventDefault();
    selected = new Set(shown.filter((r) => r.kind !== "up").map((r) => r.key));
    markSelection(i);
    renderDeck();
  }
}

// ---- the deck --------------------------------------------------------------------------------

function fact(dt, dd, tone = "") {
  return [el("dt", { text: dt }), el("dd", { class: tone, text: dd })];
}

let peeking = 0;
async function renderDeck() {
  const deck = $("deck");
  deck.hidden = !archive;
  $("layout").classList.toggle("with-deck", !!archive);
  if (!archive) return;
  const single = selected.size === 1 ? [...selected][0] : null;
  const entry = single && single.startsWith("e:") ? archive.entries[Number(single.slice(2))] : null;
  const glyph = $("deck-glyph");
  glyph.replaceChildren(icon(entry ? KIND_ICON[kindOf(entry.name)] || "file" : "archive"));
  glyph.dataset.kind = entry ? kindOf(entry.name) : "archive";
  const facts = $("facts");
  const preview = $("preview");
  if (entry) {
    $("deck-title").textContent = baseName(entry.name);
    $("deck-sub").textContent = entry.packed != null ? t("deck.packedLine", { size: size(entry.size), packed: size(entry.packed) }) : size(entry.size);
    facts.replaceChildren(
      ...fact(t("fact.where"), entry.name.includes("/") ? entry.name.slice(0, entry.name.lastIndexOf("/")) : archive.name),
      ...(entry.modified_secs ? fact(t("fact.modified"), when(entry.modified_secs)) : []),
      ...(entry.encrypted ? fact(t("fact.locked"), t("fact.lockedYes"), "warn") : []),
    );
    preview.hidden = false;
    preview.replaceChildren(el("div", { class: "none", text: t("preview.loading") }));
    const ticket = ++peeking;
    try {
      const p = await invoke("peek", { index: entry.index });
      if (ticket !== peeking) return;
      if (p.kind === "text") preview.replaceChildren(el("pre", { text: p.text + (p.cut ? `\n… ${t("preview.cut")}` : "") }));
      else if (p.kind === "image") preview.replaceChildren(el("img", { src: p.src, alt: baseName(entry.name) }));
      else preview.replaceChildren(el("div", { class: "none", text: t(p.kind === "large" ? "preview.large" : "preview.binary") }));
    } catch (e) {
      if (ticket !== peeking) return;
      if (e && (e.code === "password_needed" || e.code === "wrong_password")) {
        preview.replaceChildren(el("div", { class: "none", text: t("preview.locked") }));
      } else {
        preview.replaceChildren(el("div", { class: "none", text: reason(e) }));
      }
    }
    return;
  }
  peeking++;
  preview.hidden = true;
  $("deck-title").textContent = archive.name;
  $("deck-sub").textContent = `${archive.format}${archive.parts > 1 ? ` · ${t("deck.parts", { n: archive.parts })}` : ""}`;
  const ratio = archive.size ? archive.packed / archive.size : 1;
  facts.replaceChildren(
    ...fact(t("fact.files"), num(archive.files)),
    ...fact(t("fact.size"), size(archive.size)),
    ...fact(t("fact.packed"), `${size(archive.packed)}${archive.size ? ` · ${t("fold.smaller", { p: num(Math.max(0, (1 - ratio) * 100)) })}` : ""}`),
    ...(archive.encrypted ? fact(t("fact.locked"), t("fact.lockedYes"), "warn") : []),
    ...(archive.solid ? fact(t("fact.solid"), t("fact.solidYes")) : []),
    ...(archive.encoding ? fact(t("fact.names"), t("fact.namesRead", { cp: archive.encoding }), "good") : []),
    ...(archive.comment ? fact(t("fact.comment"), archive.comment) : []),
    ...(selected.size > 1 ? fact(t("fact.selected"), num(selected.size)) : []),
  );
}

// ---- running something ---------------------------------------------------------------------------

function runArea(area) {
  area.hidden = false;
  area.replaceChildren(
    el("div", { class: "run-bar" }, el("span")),
    el("div", { class: "run-text" }, el("span", { class: "name", text: t("run.starting") }), el("span", { class: "pct", text: "" })),
    el("div", {}, el("button", { type: "button", class: "ghost small-btn", text: t("act.stop"), onclick: () => invoke("cancel") })),
  );
}
function onProgress(p) {
  if (!running || running.op !== p.payload.op) return;
  const { done, total, name } = p.payload;
  const area = running.area;
  if (!area) return;
  const pct = total ? Math.min(100, (done / total) * 100) : 0;
  area.querySelector(".run-bar span")?.style.setProperty("--done", `${pct}%`);
  const n = area.querySelector(".run-text .name");
  if (n) n.textContent = name ? baseName(name) : t("run.finishing");
  const pc = area.querySelector(".run-text .pct");
  if (pc) pc.textContent = total ? `${num(pct)}% · ${size(done)} / ${size(total)}` : size(done);
}

/// Run an operation and handle its outcome, which is the command's own reply
/// (progress alone comes as events).
async function operate(op, command, args) {
  try {
    const result = await invoke(command, args);
    if (op === "hash" && result === null) {
      if (running) running.area.hidden = true;
      running = null;
      return;
    }
    await onFinished({ op, ok: true, result });
  } catch (e) {
    await onFinished({ op, ok: false, code: e && e.code, message: e && e.message });
  }
}

async function onFinished(f) {
  const was = running;
  running = null;
  for (const id of ["landing-go", "maker-go", "convert-go", "hash-go"]) $(id).disabled = false;
  if (was && was.area) was.area.hidden = true;
  if (!f.ok) {
    if (f.code === "cancelled") { toast(t("done.stopped")); return; }
    if (f.code === "password_needed" || f.code === "wrong_password") {
      if (was && was.dialog) was.dialog.close();
      askPassword(archive ? archive.name : "", f.code === "wrong_password", was ? was.retry : null);
      return;
    }
    toast(t("done.failed"), reason(f), "bad");
    return;
  }
  const r = f.result;
  const show = { label: t("act.show"), run: () => invoke("show_result") };
  if (f.op === "extract") {
    $("landing").close();
    toast(t("done.extracted", { n: num(r.files), where: r.where }), size(r.bytes), "good", show);
    announce(t("done.extracted", { n: r.files, where: r.where }));
  } else if (f.op === "test") {
    if (r.failed.length) toast(t("done.testBad", { n: r.failed.length }), r.failed.map((x) => x.name || x.why).slice(0, 4).join(", "), "bad");
    else toast(t("done.testGood", { n: num(r.files) }), size(r.bytes), "good");
  } else if (f.op === "create") {
    $("maker").close();
    toast(t("done.created", { name: r.name }), r.parts > 1 ? t("done.parts", { n: r.parts, size: size(r.size) }) : size(r.size), "good", show);
  } else if (f.op === "convert") {
    $("converter").close();
    toast(t("done.converted", { name: r.name }), "", "good", show);
  } else if (f.op === "hash") {
    renderHashes(r);
  } else if (f.op === "repair") {
    if (r.damaged === 0) toast(t("done.nothingDamaged"), "", "good");
    else if (r.whole) {
      toast(t("done.repaired", { name: r.name }), t("done.repairedBody", { n: num(r.damaged), size: size(r.bytes) }), "good", show);
      if (r.opened) handleOpened(r.opened);
    } else toast(t("done.notRepaired"), t("done.notRepairedBody", { n: num(r.damaged), m: num(r.repaired) }), "bad");
  }
}

// ---- opening ----------------------------------------------------------------------------------------

function showArchive(view) {
  archive = view;
  tree = buildTree(view.entries);
  folder = "";
  selected.clear();
  anchor = null;
  $("home").hidden = true;
  $("browser").hidden = false;
  // One top folder: show its inside straight away.
  const top = tree.get("");
  if (top && top.files.length === 0 && top.folders.size === 1) folder = [...top.folders.values()][0];
  renderBrowser();
  renderDeck();
  announce(t("announce.opened", { name: view.name, n: view.files }));
}

function closeArchive() {
  invoke("close_archive");
  archive = null;
  $("browser").hidden = true;
  $("home").hidden = false;
  renderDeck();
}

async function handleOpened(outcome, extract = false) {
  if (!outcome) return;
  if (outcome.archive) {
    showArchive(outcome.archive);
    if (extract) openLanding(null);
  } else if (outcome.password_for) {
    askPassword(outcome.password_for, !!outcome.wrong, extract ? () => openLanding(null) : null);
  } else if (outcome.damaged) {
    toast(t("damaged.title"), t("damaged.body"), "bad", { label: t("act.repair"), run: startRepair });
  }
}

async function openArchive() {
  try { await handleOpened(await invoke("open_archive")); } catch (e) { toast(t("done.cannotOpen"), reason(e), "bad"); }
}

function askPassword(name, wrong, retry) {
  afterPassword = retry;
  $("password-text").textContent = t("password.text", { name });
  $("password-wrong").hidden = !wrong;
  $("password-input").value = "";
  if (!$("password").open) $("password").showModal();
  $("password-input").focus();
}

async function submitPassword(e) {
  e.preventDefault();
  const password = $("password-input").value;
  try {
    const outcome = await invoke("open_with_password", { password });
    if (outcome.password_for) { $("password-wrong").hidden = false; $("password-input").select(); return; }
    $("password").close();
    if (!archive || outcome.archive.name !== archive.name) showArchive(outcome.archive);
    else { archive = outcome.archive; renderDeck(); }
    const retry = afterPassword;
    afterPassword = null;
    if (retry) retry();
  } catch (err) {
    toast(t("done.cannotOpen"), reason(err), "bad");
  }
}

// ---- the landing ----------------------------------------------------------------------------------

let landingArgs = null;
async function openLanding(only) {
  if (!archive) return;
  landingArgs = { only, base: only ? folder : null, conflict: $("landing-conflict").value || "rename", flatten: false };
  $("landing-run").hidden = true;
  try {
    renderLanding(await invoke("plan_extract", { args: landingArgs }));
    if (!$("landing").open) $("landing").showModal();
  } catch (e) {
    toast(t("done.failed"), reason(e), "bad");
  }
}

function groupNotes(list, kindKey) {
  const groups = new Map();
  for (const n of list) {
    if (!groups.has(n.kind)) groups.set(n.kind, []);
    groups.get(n.kind).push(n.name);
  }
  return [...groups].map(([kind, names]) => ({ kind, names, key: `${kindKey}.${kind}` }));
}

function renderLanding(l) {
  const line = $("landing-line");
  const parts = [icon("folder"), el("span", { text: l.folder })];
  if (l.made) parts.push(el("span", { class: "sep", text: "›" }), el("span", { class: "made", text: l.made }));
  else if (l.top && l.files + l.folders > 1) parts.push(el("span", { class: "sep", text: "›" }), el("span", { class: "made", text: l.top }));
  line.replaceChildren(...parts);
  line.setAttribute("aria-label", t("landing.lands", { where: [l.folder, l.made || (l.files + l.folders > 1 ? l.top : null)].filter(Boolean).join(" › ") }));
  $("landing-count").textContent = t("landing.count", { files: num(l.files), size: size(l.total) }) + (l.made ? ` · ${t("landing.newFolder")}` : "");
  $("landing-folder").textContent = l.folder;
  const notes = $("landing-notes");
  notes.replaceChildren();
  for (const g of groupNotes(l.warnings, "warn")) {
    notes.append(el("div", { class: "note warning" }, icon("triangle-alert"), el("div", {}, el("div", { text: t(g.key, { n: g.names.length }) }), el("div", { class: "names", text: g.names.slice(0, 6).join(", ") + (g.names.length > 6 ? " …" : "") }))));
  }
  for (const g of groupNotes(l.refused, "refused")) {
    notes.append(el("div", { class: "note refused" }, icon("ban"), el("div", {}, el("div", { text: t(g.key, { n: g.names.length }) }), el("div", { class: "names", text: g.names.slice(0, 6).join(", ") + (g.names.length > 6 ? " …" : "") }))));
  }
  if (!l.warnings.length && !l.refused.length) notes.append(el("div", { class: "note safe" }, icon("shield-check"), el("div", { text: t("landing.clean") })));
  const bomb = $("landing-bomb");
  bomb.hidden = !l.over_limit;
  $("landing-go").disabled = false;
  if (l.over_limit) {
    const box = el("input", { type: "checkbox", id: "bomb-ok", "aria-labelledby": "bomb-ok-text" });
    bomb.replaceChildren(el("div", { text: t("landing.bomb", { size: size(l.total) }) }), el("label", {}, box, el("span", { id: "bomb-ok-text", text: t("landing.bombOk") })));
    $("landing-go").disabled = true;
    box.addEventListener("change", () => { $("landing-go").disabled = !box.checked; });
  }
}

async function replan(fn) {
  try { renderLanding(await fn()); } catch (e) { toast(t("done.failed"), reason(e), "bad"); }
}

async function startExtract() {
  if (running) return;
  const allow = !!($("bomb-ok") && $("bomb-ok").checked);
  running = { op: "extract", area: $("landing-run"), dialog: $("landing"), retry: () => openLanding(landingArgs && landingArgs.only) };
  runArea(running.area);
  $("landing-go").disabled = true;
  await operate("extract", "extract", { allowLarge: allow });
}

function selectedIndices() {
  const out = new Set();
  for (const key of selected) {
    if (key.startsWith("e:")) out.add(Number(key.slice(2)));
    else if (key.startsWith("f:")) for (const i of indicesUnder(key.slice(2))) out.add(i);
  }
  return [...out];
}

async function startTest() {
  if (running || !archive) return;
  running = { op: "test", area: null, retry: startTest };
  toast(t("run.testing", { name: archive.name }));
  await operate("test", "test", {});
}

// ---- making an archive -------------------------------------------------------------------------------

function chosenFormat(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value || "7z";
}

function renderSources(view) {
  sources = view;
  const list = $("sources");
  list.replaceChildren(...(view ? view.items : []).map((s, i) => el("li", {},
    icon(s.is_dir ? "folder" : "file"),
    el("span", { class: "n", text: s.name }),
    el("span", { class: "s", text: s.is_dir ? t("maker.folder") : size(s.size) }),
    el("button", { type: "button", "aria-label": t("maker.remove", { name: s.name }), onclick: async () => renderSources(await invoke("remove_source", { index: i })) }, icon("x")))));
  if (view && !$("maker-name").value) $("maker-name").value = view.suggested || "";
  $("maker-folder").textContent = view && view.folder ? view.folder : t("maker.folderAuto");
  $("maker-go").disabled = !view || !view.items.length;
  updateMakerForm();
}

function updateMakerForm() {
  const format = chosenFormat("format");
  const level = LEVELS[Number($("maker-level").value)];
  $("maker-level-name").textContent = t(`level.${level}`);
  const pw = $("maker-password").value;
  // .eonz always hides names with a password; 7z asks.
  $("maker-hide-row").hidden = format !== "7z" || !pw;
  $("maker-recovery-row").hidden = format !== "eonz";
  $("maker-comment-row").hidden = format !== "zip";
  $("maker-pw-warn").hidden = !(format === "zip" && pw && /[^\x20-\x7e]/.test(pw));
  $("maker-format-note").textContent = t(`format.${format}`);
}

function openMaker(view) {
  if (view) renderSources(view);
  if (!$("maker").open) {
    $("maker-run").hidden = true;
    $("maker").showModal();
  }
}

async function startCreate() {
  if (running) return;
  const format = chosenFormat("format");
  const pw = $("maker-password").value;
  const settings = {
    format: FORMATS[format],
    level: LEVELS[Number($("maker-level").value)],
    password: pw || null,
    encrypt_names: $("maker-hide").checked,
    solid: true,
    comment: format === "zip" ? $("maker-comment").value || null : null,
    store_compressed: true,
    threads: 0,
    recovery_percent: format === "eonz" ? Number($("maker-recovery").value) : 0,
  };
  running = { op: "create", area: $("maker-run"), dialog: $("maker") };
  runArea(running.area);
  $("maker-go").disabled = true;
  await operate("create", "create", { args: { name: $("maker-name").value, settings, split_mb: Number($("maker-split").value) || null } });
}

async function startRepair() {
  if (running) return;
  running = { op: "repair", area: null, dialog: null };
  await operate("repair", "repair", {});
}

async function startConvert() {
  if (running) return;
  running = { op: "convert", area: $("convert-run"), dialog: $("converter"), retry: () => $("converter").showModal() };
  runArea(running.area);
  $("convert-go").disabled = true;
  const format = chosenFormat("cformat");
  await operate("convert", "convert", { settings: { format: FORMATS[format], level: "normal", solid: true, store_compressed: true } });
}

// ---- checksums ----------------------------------------------------------------------------------------

function renderAlgos() {
  const box = $("algos");
  const legend = box.querySelector("legend");
  box.replaceChildren(legend, ...ALGOS.map((a) => {
    const input = el("input", { type: "checkbox", value: a, "aria-labelledby": `al-${a}` });
    input.checked = ["crc32", "sha256", "blake3"].includes(a);
    return el("label", {}, input, el("span", { id: `al-${a}`, text: ALGO_NAMES[a] }));
  }));
}

async function startHash() {
  if (running) return;
  const algorithms = [...$("algos").querySelectorAll("input:checked")].map((i) => i.value);
  if (!algorithms.length) return;
  running = { op: "hash", area: $("hash-run") };
  runArea(running.area);
  $("hash-go").disabled = true;
  await operate("hash", "hash_pick", { algorithms });
  $("hash-go").disabled = false;
}

function renderHashes(lines) {
  $("hash-results").replaceChildren(...lines.map((l) => el("div", { class: "hash-file" },
    el("h3", { text: `${l.name} · ${size(l.size)}` }),
    ...l.sums.map((s) => el("div", { class: "hash-line" },
      el("span", { class: "muted", text: s.algo }),
      el("code", { text: s.value }),
      el("button", { type: "button", "aria-label": t("hash.copy", { algo: s.algo }), onclick: () => { navigator.clipboard.writeText(s.value); announce(t("hash.copied")); } }, icon("copy")))))));
}

// ---- settings ------------------------------------------------------------------------------------------

async function saveSettings() {
  boot.theme = $("set-theme").value;
  boot.language = $("set-language").value;
  await invoke("save_settings", { theme: boot.theme, language: boot.language });
  applyTheme(boot.theme);
  await loadStrings();
  if (archive) { renderBrowser(); renderDeck(); }
  updateMakerForm();
}

// ---- wiring -------------------------------------------------------------------------------------------------

function wire() {
  $("win-min").addEventListener("click", () => appWindow.minimize());
  $("win-max").addEventListener("click", () => appWindow.toggleMaximize());
  $("win-close").addEventListener("click", () => appWindow.close());
  for (const id of ["t-open", "h-open"]) $(id).addEventListener("click", openArchive);
  for (const id of ["t-new", "h-new"]) $(id).addEventListener("click", () => openMaker(null));
  $("t-hash").addEventListener("click", () => { renderAlgos(); $("hash-results").replaceChildren(); $("hash-run").hidden = true; $("hasher").showModal(); });
  $("close-archive").addEventListener("click", closeArchive);
  $("find").addEventListener("input", () => { selected.clear(); renderBrowser(); renderDeck(); });
  $("rows").addEventListener("keydown", onRowsKey);
  $("d-extract").addEventListener("click", () => openLanding(null));
  $("extract-selected").addEventListener("click", () => openLanding(selectedIndices()));
  $("d-test").addEventListener("click", startTest);
  $("d-convert").addEventListener("click", () => { $("convert-run").hidden = true; $("convert-text").textContent = t("convert.text", { name: archive.name }); $("converter").showModal(); });
  $("landing-cancel").addEventListener("click", () => { if (running) invoke("cancel"); $("landing").close(); });
  $("landing-go").addEventListener("click", startExtract);
  $("landing-change").addEventListener("click", () => replan(() => invoke("change_destination")));
  $("landing-conflict").addEventListener("change", () => { if (landingArgs) { landingArgs.conflict = $("landing-conflict").value; replan(() => invoke("plan_extract", { args: landingArgs })); } });
  $("maker-add").addEventListener("click", async () => renderSources(await invoke("pick_sources")));
  $("maker-add-folder").addEventListener("click", async () => renderSources(await invoke("pick_source_folder")));
  $("maker-change").addEventListener("click", async () => renderSources(await invoke("pick_output")));
  $("maker-cancel").addEventListener("click", async () => { if (running) { invoke("cancel"); return; } await invoke("clear_sources"); $("maker-name").value = ""; renderSources(null); $("maker").close(); });
  $("maker-go").addEventListener("click", startCreate);
  for (const n of document.querySelectorAll('input[name="format"]')) n.addEventListener("change", updateMakerForm);
  $("maker-level").addEventListener("input", updateMakerForm);
  $("maker-password").addEventListener("input", updateMakerForm);
  $("convert-cancel").addEventListener("click", () => { if (running) invoke("cancel"); $("converter").close(); });
  $("convert-go").addEventListener("click", startConvert);
  $("password-form").addEventListener("submit", submitPassword);
  $("password-cancel").addEventListener("click", () => { afterPassword = null; $("password").close(); });
  $("hash-close").addEventListener("click", () => { if (running) invoke("cancel"); $("hasher").close(); });
  $("hash-go").addEventListener("click", startHash);
  $("open-settings").addEventListener("click", () => {
    $("set-theme").value = boot.theme || "system";
    $("set-language").value = boot.language || "";
    $("menu-section").hidden = !boot.windows;
    $("set-menu").checked = !!boot.menu;
    $("about").textContent = t("settings.about", { version: boot.version });
    $("settings").showModal();
  });
  $("set-theme").addEventListener("change", saveSettings);
  $("set-language").addEventListener("change", saveSettings);
  $("set-menu").addEventListener("change", async () => {
    try { boot.menu = await invoke("set_menu", { enabled: $("set-menu").checked }); $("set-menu").checked = boot.menu; announce(t(boot.menu ? "settings.menuAdded" : "settings.menuRemoved")); } catch (e) { toast(t("done.failed"), reason(e), "bad"); }
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(boot.theme));
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());
}

async function start() {
  boot = await invoke("boot");
  applyTheme(boot.theme);
  await loadStrings();
  wire();
  document.querySelector('input[name="format"][value="7z"]').checked = true;
  document.querySelector('input[name="cformat"][value="7z"]').checked = true;
  renderAlgos();
  await listen("progress", onProgress);
  await listen("drag", (e) => { $("veil").hidden = !e.payload; });
  await listen("opened", (e) => handleOpened(e.payload.outcome, e.payload.extract));
  await listen("sources", (e) => openMaker(e.payload));
  if (boot.archive) showArchive(boot.archive);
  if (boot.password_for) askPassword(boot.password_for, false, boot.start === "extract" ? () => openLanding(null) : null);
  else if (boot.archive && boot.start === "extract") openLanding(null);
  if (boot.sources) openMaker(boot.sources);
  updateMakerForm();
  document.body.dataset.ready = "1";
}

start();
