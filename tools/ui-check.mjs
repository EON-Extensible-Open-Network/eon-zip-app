// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 EON contributors
//
// Drives the real EON Zip window through the WebView2 DevTools protocol. The
// program runs with a private data folder; the archives are made here, in a
// temporary folder, one of them built by hand to attack. The right-click menu
// is switched on and off under a registry key of its own, deleted at the end,
// never the person's. No dependencies (Node 22+), Windows, debug build.
//
//   node tools/ui-check.mjs --app <eon-zip.exe> [--shots <dir>]

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const arg = (name) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const appExe = arg("--app") && resolve(arg("--app"));
const shots = arg("--shots");
if (!appExe) { console.error("usage: node tools/ui-check.mjs --app <exe> [--shots <dir>]"); process.exit(2); }
if (shots) mkdirSync(shots, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = mkdtempSync(join(tmpdir(), "eon-zip-ui-"));
const data = join(root, "data");
const work = join(root, "files");
mkdirSync(data, { recursive: true });
mkdirSync(work, { recursive: true });
const port = 9300 + Math.floor(Math.random() * 500);
const regRoot = `Software\\EONZipUiTest${process.pid}`;
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures++;
};

// ---- the files --------------------------------------------------------------------------
const proje = join(work, "Proje Şirketi");
mkdirSync(join(proje, "Belgeler"), { recursive: true });
writeFileSync(join(proje, "Belgeler", "rapor.txt"), Array.from({ length: 400 }, (_, i) => `satır ${i}: bütçe onaylandı`).join("\n"));
writeFileSync(join(proje, "notlar.md"), "# Notlar\n\nToplantı perşembe.\n");
writeFileSync(join(work, "tek.txt"), "bir dosya");
writeFileSync(join(work, "iki.txt"), "iki dosya");

const cli = (...a) => spawnSync(appExe, a, { encoding: "utf8" });
const made = cli("create", join(work, "proje.7z"), proje);
const locked = cli("create", join(work, "gizli.7z"), proje, "-p", "doğru parola");

// A ZIP written by hand, the way an attacker would: stored entries, no tool's rules.
function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
  return ~c >>> 0;
}
function hostileZip(path, entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const n = Buffer.from(name, "utf8");
    const body = Buffer.from(text, "utf8");
    const crc = crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(body.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(offset, 42);
    locals.push(local, n, body);
    central.push(cd, n);
    offset += 30 + n.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  writeFileSync(path, Buffer.concat([...locals, cdBuf, end]));
}
hostileZip(join(work, "fatura.zip"), [
  ["../kaçtı.txt", "dışarıda"],
  ["..\\..\\Startup\\kötü.lnk", "x"],
  ["güvenli/fatura.pdf.exe", "yalnızca metin"],
  ["güvenli/belge.txt", "içeride"],
]);

writeFileSync(join(data, "settings.json"), JSON.stringify({ language: "en", theme: "dark" }));
const env = {
  ...process.env,
  EON_ZIP_DATA: data,
  EON_ZIP_REG_ROOT: `${regRoot}\\Classes`,
  EON_WEBVIEW_ARGS: `--remote-debugging-port=${port}`,
};

let cdp;
async function devtools() {
  for (let i = 0; i < 300; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
        let next = 1; const waiting = new Map();
        ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } else if (m.method === "Runtime.exceptionThrown") { console.error("PAGE EXCEPTION", JSON.stringify(m.params.exceptionDetails).slice(0, 600)); } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") { console.error("PAGE CONSOLE", JSON.stringify(m.params.args).slice(0, 400)); } };
        return { send: (method, params = {}) => new Promise((ok) => { const id = next++; waiting.set(id, ok); ws.send(JSON.stringify({ id, method, params })); }), close: () => ws.close() };
      }
    } catch { /* not yet */ }
    await sleep(200);
  }
  throw new Error("the window's DevTools endpoint never appeared");
}
async function js(expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
}
async function until(expression, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(expression).catch(() => false)) return true; await sleep(100); }
  return false;
}
async function key(keyName) {
  await js(`(() => { const t = document.activeElement || document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, bubbles: true, cancelable: true })); })()`);
}
async function type(text) {
  await js(`(() => { const t = document.activeElement; t.value = (t.value || '') + ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
}
/// A toast from the previous action must not answer for the next one.
async function clearToasts() {
  await js(`document.getElementById('toasts').replaceChildren()`);
}
/// Submit the form the focused field is in, as Enter in a text field does.
async function submit() {
  await js(`document.activeElement.form.requestSubmit()`);
}
async function shot(name) {
  if (!shots) return;
  await sleep(350);
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(shots, `zip-${name}.png`), Buffer.from(r.result.data, "base64"));
}
/// A second start, as the right-click menu and "Open with" do.
async function handOver(...args) {
  const second = spawn(appExe, args, { env, stdio: "ignore" });
  return new Promise((r) => { const t = setTimeout(() => r(false), 15000); second.on("exit", () => { clearTimeout(t); r(true); }); });
}
const row = (name) => `[...document.querySelectorAll('#rows .row')].find(r => r.querySelector('.name span').textContent === ${JSON.stringify(name)})`;
const toastHas = (text) => `[...document.querySelectorAll('.toast')].some(t => t.textContent.includes(${JSON.stringify(text)}))`;

let app;
try {
  console.log("EON Zip interface check");
  check("the command line makes archives (one with a password)", made.status === 0 && locked.status === 0, made.stderr + locked.stderr);
  app = spawn(appExe, [], { env, stdio: "ignore" });
  cdp = await devtools();
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.send("Runtime.enable");

  check("the window opens home, with two ways in that are not dragging", await until(`document.body.dataset.ready === '1' && !document.getElementById('home').hidden && !document.getElementById('h-open').hidden && !document.getElementById('h-new').hidden`, 25000));
  await shot("01-home");

  // ---- browsing -------------------------------------------------------------------------
  check("a second start opens an archive in the open window", await handOver(join(work, "proje.7z")) && await until(`!document.getElementById('browser').hidden`, 10000));
  check("one top folder is opened straight away", await until(`[...document.querySelectorAll('#crumb-list button')].map(b => b.textContent).join('/') === 'proje.7z/Proje Şirketi'`));
  check("the archive's facts are in the panel", await js(`document.getElementById('deck-title').textContent === 'proje.7z' && document.getElementById('facts').textContent.includes('Files')`));
  await js(`${row("Belgeler")}.focus()`);
  await key("Enter");
  check("Enter opens a folder", await until(`!!${row("rapor.txt")}`));
  await js(`${row("rapor.txt")}.click()`);
  check("a text file is previewed without extracting", await until(`document.querySelector('#preview pre')?.textContent.startsWith('satır 0: bütçe')`, 8000));
  await shot("02-preview");
  await js(`${row("rapor.txt")}.focus()`);
  await key("Backspace");
  check("Backspace goes back up", await until(`!!${row("notlar.md")}`));
  await js(`document.getElementById('find').focus()`);
  await type("rapor");
  check("search finds a name anywhere in the archive", await until(`document.querySelectorAll('#rows .row').length === 1 && ${row("Proje Şirketi/Belgeler/rapor.txt")} !== undefined`));
  await js(`(() => { const f = document.getElementById('find'); f.value = ''; f.dispatchEvent(new Event('input')); })()`);

  // ---- the landing ------------------------------------------------------------------------
  await js(`document.getElementById('d-extract').click()`);
  check("Extract shows where it lands before writing", await until(`document.getElementById('landing').open && document.getElementById('landing-line').textContent.includes('Proje Şirketi')`));
  check("and that nothing tries to leave", await js(`!!document.querySelector('#landing-notes .note.safe')`));
  await shot("03-landing");
  await clearToasts();
  await js(`document.getElementById('landing-go').click()`);
  check("it extracts and says where", await until(`${toastHas("Extracted into")}`, 20000));
  const out = join(work, "Proje Şirketi (1)", "Belgeler", "rapor.txt");
  check("into a new folder, not over the original", existsSync(out) && readFileSync(out, "utf8").startsWith("satır 0"), readdirSync(work).join(", "));

  await clearToasts();
  await js(`document.getElementById('d-test').click()`);
  check("Test reads every file and says they are intact", await until(`${toastHas("is intact")}`, 20000));

  // ---- an archive built to attack -----------------------------------------------------------
  check("a hostile archive opens", await handOver(join(work, "fatura.zip")) && await until(`document.getElementById('deck-title').textContent === 'fatura.zip'`, 10000));
  await js(`document.getElementById('d-extract').click()`);
  check("the landing names what climbs out, refused", await until(`document.getElementById('landing').open && !!document.querySelector('#landing-notes .note.refused')`));
  check("and the program dressed as a document", await js(`document.getElementById('landing-notes').textContent.includes('dressed as documents')`));
  await shot("04-hostile");
  await clearToasts();
  await js(`document.getElementById('landing-go').click()`);
  const extracted = await until(`${toastHas("Extracted into")}`, 15000);
  check("only what is safe is written", extracted && existsSync(join(work, "güvenli", "belge.txt")),
    readdirSync(work, { recursive: true }).join(" | "));
  check("nothing escaped the folder", !existsSync(join(root, "kaçtı.txt")) && !existsSync(join(work, "kaçtı.txt")));

  // ---- a password ------------------------------------------------------------------------------
  check("a locked archive asks for its password", await handOver(join(work, "gizli.7z")) && await until(`document.getElementById('password').open`, 10000));
  await js(`document.getElementById('password-input').focus()`);
  await type("yanlış");
  await submit();
  check("a wrong password is said so, and asked again", await until(`!document.getElementById('password-wrong').hidden && document.getElementById('password').open`));
  await js(`document.getElementById('password-input').value = ''`);
  await type("doğru parola");
  await submit();
  check("the right one opens it", await until(`!document.getElementById('password').open && document.getElementById('deck-title').textContent === 'gizli.7z'`, 10000));

  // ---- converting -----------------------------------------------------------------------------
  await js(`document.getElementById('d-convert').click()`);
  await until(`document.getElementById('converter').open`);
  await js(`document.querySelector('input[name="cformat"][value="zip"]').click()`);
  await clearToasts();
  await js(`document.getElementById('convert-go').click()`);
  check("it converts into another format beside it", await until(`${toastHas("gizli.zip")}`, 20000) && existsSync(join(work, "gizli.zip")));

  // ---- making an archive ----------------------------------------------------------------------------
  check("files handed over start a new archive", await handOver("--new", join(work, "tek.txt"), join(work, "iki.txt")) && await until(`document.getElementById('maker').open && document.querySelectorAll('#sources li').length === 2`, 10000));
  await js(`document.querySelector('input[name="format"][value="zip"]').click()`);
  await js(`document.getElementById('maker-password').focus()`);
  await type("parolağ");
  check("a ZIP password 7-Zip cannot open is warned about", await until(`!document.getElementById('maker-pw-warn').hidden`));
  await shot("05-maker");
  await js(`(() => { const p = document.getElementById('maker-password'); p.value = 'parola1'; p.dispatchEvent(new Event('input')); })()`);
  check("and the warning goes with letters it can", await until(`document.getElementById('maker-pw-warn').hidden`));
  await js(`(() => { const n = document.getElementById('maker-name'); n.value = 'iki dosya'; })()`);
  await clearToasts();
  await js(`document.getElementById('maker-go').click()`);
  check("the archive is made", await until(`${toastHas("iki dosya.zip")}`, 20000) && existsSync(join(work, "iki dosya.zip")));
  const sevenZip = ["C:\\Program Files\\7-Zip\\7z.exe"].find((p) => existsSync(p));
  if (sevenZip) {
    const t = spawnSync(sevenZip, ["t", join(work, "iki dosya.zip"), "-pparola1"], { encoding: "utf8" });
    check("and the real 7-Zip opens it", t.status === 0, t.stdout);
  }

  // ---- checksums, settings, the menu ----------------------------------------------------------------
  await js(`document.getElementById('t-hash').click()`);
  check("Checksums offers seven algorithms", await until(`document.getElementById('hasher').open && document.querySelectorAll('#algos input').length === 7`));
  await js(`document.getElementById('hasher').close()`);

  await js(`document.getElementById('open-settings').click()`);
  check("settings open, with the right-click menu on Windows", await until(`document.getElementById('settings').open && !document.getElementById('menu-section').hidden`));
  await js(`(() => { const c = document.getElementById('set-menu'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
  await sleep(800);
  const q = spawnSync("reg", ["query", `HKCU\\${regRoot}\\Classes\\SystemFileAssociations\\.7z\\shell\\EONZip.Extract\\command`], { encoding: "utf8" });
  check("the menu is written (under the test's own key)", q.status === 0 && q.stdout.includes("--extract"), q.stderr);
  await js(`(() => { const c = document.getElementById('set-menu'); c.checked = false; c.dispatchEvent(new Event('change')); })()`);
  await sleep(800);
  const gone = spawnSync("reg", ["query", `HKCU\\${regRoot}\\Classes\\*\\shell\\EONZip.Add`], { encoding: "utf8" });
  check("and taken away again", gone.status !== 0);
  await js(`(() => { const s = document.getElementById('set-language'); s.value = 'tr'; s.dispatchEvent(new Event('change')); })()`);
  await js(`(() => { const s = document.getElementById('set-theme'); s.value = 'light'; s.dispatchEvent(new Event('change')); })()`);
  check("Turkish, everywhere", await until(`document.getElementById('d-extract').textContent.includes('Çıkar') && document.getElementById('t-new').textContent.includes('Yeni arşiv')`));
  check("the light theme", await until(`document.documentElement.dataset.theme === 'light'`));
  await js(`document.getElementById('settings').close()`);
  await shot("06-light-turkish");

  const unnamed = await js(`[...document.querySelectorAll('button, input, select')].filter(e => {
    if (e.closest('[hidden], dialog:not([open])')) return false;
    const label = e.getAttribute('aria-label') || e.textContent.trim() || (e.getAttribute('aria-labelledby') || '').split(' ').map(id => document.getElementById(id)?.textContent.trim()).join('') || (e.id && document.querySelector('label[for="' + e.id + '"]')?.textContent.trim()) || e.closest('label')?.textContent.trim();
    return !label;
  }).map(e => e.outerHTML.slice(0, 90))`);
  check("every visible control has a name", unnamed.length === 0, JSON.stringify(unnamed));
} catch (error) {
  failures++;
  console.error(`  FAIL  ${error.stack || error}`);
} finally {
  cdp?.close();
  try { app?.kill(); } catch { /* gone */ }
  spawnSync("reg", ["delete", `HKCU\\${regRoot}`, "/f"], { stdio: "ignore" });
  await sleep(1500);
  try { rmSync(root, { recursive: true, force: true }); } catch { /* in use */ }
}
console.log(failures ? `\n${failures} check(s) failed.` : "\nall checks passed");
process.exit(failures ? 1 : 0);
