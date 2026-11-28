// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 EON contributors
//
// Additional permission under GNU GPL version 3 section 7:
// see LICENSE-EXCEPTION.md (EON Module ABI Exception 1.0).

//! EON Zip -- the window and the command line.
//!
//! ```text
//! eon-zip [FILE...]                    open an archive, or start a new one from files
//! eon-zip --extract ARCHIVE            open it at the landing (the right-click menu)
//! eon-zip --new FILE...                start a new archive from these (the right-click menu)
//! eon-zip list ARCHIVE [-p PASSWORD]
//! eon-zip extract ARCHIVE [FOLDER] [-p PASSWORD]
//! eon-zip create ARCHIVE FILE... [-p PASSWORD] [--level LEVEL]
//! eon-zip test ARCHIVE [-p PASSWORD]
//! eon-zip hash FILE...
//! eon-zip --selftest [REPORT]
//! eon-zip --version
//! ```
//!
//! A release build on Windows has no console of its own: the command line's
//! output shows when redirected (`> out.txt`, `| more`).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod checks;
mod selftest;
mod shell;

use eon_zip_core::format::{self, Format};
use eon_zip_core::hash::Algorithm;
use eon_zip_core::{
    read::archive_stem, Archive, Cancel, Conflict, Extract, Level, Plan, Progress, Settings,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

const INDEX: &str = include_str!("../../src/index.html");
const SCRIPT: &str = include_str!("../../src/app.js");
pub const EN: &str = include_str!("../i18n/en.json");
pub const TR: &str = include_str!("../i18n/tr.json");

/// The commands below, by name: the interface may invoke only these
/// (`--selftest` checks). Keep in step with `generate_handler!`.
const COMMANDS: &[&str] = &[
    "strings",
    "boot",
    "open_archive",
    "open_with_password",
    "close_archive",
    "archive",
    "peek",
    "plan_extract",
    "change_destination",
    "extract",
    "test",
    "cancel",
    "pick_sources",
    "pick_source_folder",
    "remove_source",
    "clear_sources",
    "pick_output",
    "create",
    "convert",
    "hash_pick",
    "show_result",
    "repair",
    "save_settings",
    "set_menu",
];

fn data_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("EON_ZIP_DATA") {
        return PathBuf::from(d);
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default();
    let base = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA")
            .map_or_else(|| home.join("AppData").join("Local"), PathBuf::from)
    } else if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map_or_else(|| home.join(".local").join("share"), PathBuf::from)
    };
    base.join("EON").join("Zip")
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Prefs {
    theme: String,
    language: String,
}

impl Prefs {
    fn load(data: &Path) -> Self {
        std::fs::read(data.join("settings.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    fn save(&self, data: &Path) {
        let _ = std::fs::create_dir_all(data);
        if let Ok(t) = serde_json::to_vec_pretty(self) {
            let tmp = data.join("settings.json.new");
            if std::fs::write(&tmp, t).is_ok() {
                let _ = std::fs::rename(tmp, data.join("settings.json"));
            }
        }
    }
}

/// Everything the window holds. Paths stay here.
#[derive(Default)]
struct App {
    data: PathBuf,
    prefs: Mutex<Prefs>,
    archive: Mutex<Option<Archive>>,
    /// An archive waiting for its password.
    pending: Mutex<Option<PathBuf>>,
    /// A damaged `.eonz` that its recovery data may repair.
    damaged: Mutex<Option<PathBuf>>,
    sources: Mutex<Vec<PathBuf>>,
    destination: Mutex<Option<PathBuf>>,
    output: Mutex<Option<PathBuf>>,
    how: Mutex<Extract>,
    busy: Mutex<Option<Cancel>>,
    result: Mutex<Option<PathBuf>>,
    /// What the command line asked for at start: "extract" or "new".
    start: Mutex<Option<String>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

type State<'a> = tauri::State<'a, Arc<App>>;

#[derive(Debug, Serialize)]
struct Failure {
    code: String,
    message: String,
}

impl From<eon_zip_core::Error> for Failure {
    fn from(e: eon_zip_core::Error) -> Self {
        Failure {
            code: e.code().to_owned(),
            message: e.to_string(),
        }
    }
}

fn failure(code: &str, message: impl Into<String>) -> Failure {
    Failure {
        code: code.to_owned(),
        message: message.into(),
    }
}

fn name_of(p: &Path) -> String {
    p.file_name().map_or_else(
        || p.to_string_lossy().into_owned(),
        |n| n.to_string_lossy().into_owned(),
    )
}

fn language(state: &App) -> String {
    let l = lock(&state.prefs).language.clone();
    if l.is_empty() {
        "en".into()
    } else {
        l
    }
}

fn text(key: &str, lang: &str) -> String {
    let catalogue: Value =
        serde_json::from_str(if lang.starts_with("tr") { TR } else { EN }).unwrap_or(Value::Null);
    catalogue[key].as_str().unwrap_or(key).to_owned()
}

// ---- views: what the interface is handed --------------------------------------------

fn archive_view(a: &Archive) -> Value {
    let files = a.entries.iter().filter(|e| !e.is_dir).count();
    let size: u64 = a.entries.iter().map(|e| e.size).sum();
    let packed = a
        .parts
        .iter()
        .filter_map(|p| std::fs::metadata(p).ok())
        .map(|m| m.len())
        .sum::<u64>();
    json!({
        "name": eon_zip_core::volume::joined_name(&a.path),
        "format": a.format.name(),
        "parts": a.parts.len(),
        "files": files,
        "size": size,
        "packed": packed,
        "encrypted": a.encrypted(),
        "encoding": a.encoding,
        "comment": a.comment,
        "solid": a.solid,
        "entries": a.entries,
    })
}

fn sources_view(sources: &[PathBuf], output: Option<&Path>) -> Value {
    let items: Vec<Value> = sources
        .iter()
        .map(|p| {
            let meta = std::fs::metadata(p).ok();
            json!({
                "name": name_of(p),
                "is_dir": meta.as_ref().is_some_and(std::fs::Metadata::is_dir),
                "size": meta.map_or(0, |m| m.len()),
            })
        })
        .collect();
    let suggested = match sources {
        [one] => one
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default(),
        [first, ..] => first
            .parent()
            .map(name_of)
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "archive".into()),
        [] => String::new(),
    };
    let folder = output.map(Path::to_path_buf).or_else(|| {
        sources
            .first()
            .and_then(|p| p.parent().map(Path::to_path_buf))
    });
    json!({
        "items": items,
        "suggested": suggested,
        "folder": folder.as_deref().map(name_of),
    })
}

fn landing(plan: &Plan, destination: &Path) -> Value {
    let rel = plan
        .root
        .strip_prefix(destination)
        .ok()
        .map(name_of)
        .filter(|n| !n.is_empty());
    let files = plan.items.iter().filter(|i| !i.is_dir).count();
    let folders = plan.items.iter().filter(|i| i.is_dir).count();
    // Where the top folder of the files lands, said in names only.
    let top = plan
        .items
        .iter()
        .find_map(|i| {
            i.target
                .strip_prefix(&plan.root)
                .ok()
                .and_then(|r| r.components().next())
        })
        .map(|c| c.as_os_str().to_string_lossy().into_owned());
    json!({
        "folder": name_of(destination),
        "made": rel,
        "top": top,
        "files": files,
        "folders": folders,
        "total": plan.total,
        "warnings": plan.warnings.iter().map(|(n, w)| json!({ "name": n, "kind": w })).collect::<Vec<_>>(),
        "refused": plan.refused.iter().map(|(n, r)| json!({ "name": n, "kind": r })).collect::<Vec<_>>(),
        "over_limit": plan.over_limit,
    })
}

// ---- commands ----------------------------------------------------------------------------

#[tauri::command(async)]
fn strings(language: String) -> Value {
    serde_json::from_str(if language.starts_with("tr") { TR } else { EN }).unwrap_or(Value::Null)
}

#[tauri::command(async)]
fn boot(state: State<'_>) -> Value {
    let prefs = lock(&state.prefs).clone();
    let archive = lock(&state.archive).as_ref().map(archive_view);
    let sources = lock(&state.sources).clone();
    let pending = lock(&state.pending).as_deref().map(name_of);
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "theme": prefs.theme,
        "language": prefs.language,
        "windows": cfg!(windows),
        "menu": shell::installed(),
        "archive": archive,
        "password_for": pending,
        "sources": (!sources.is_empty()).then(|| sources_view(&sources, lock(&state.output).as_deref())),
        "start": lock(&state.start).take(),
    })
}

/// Open `path`; on a missing password, keep it waiting.
fn open_path(state: &App, path: &Path, password: Option<&str>) -> Result<Value, Failure> {
    match Archive::open(path, password, Some(&language(state))) {
        Ok(a) => {
            let v = archive_view(&a);
            *lock(&state.archive) = Some(a);
            *lock(&state.pending) = None;
            *lock(&state.destination) = None;
            Ok(json!({ "archive": v }))
        }
        Err(eon_zip_core::Error::PasswordNeeded) => {
            *lock(&state.pending) = Some(path.to_path_buf());
            Ok(json!({ "password_for": name_of(path) }))
        }
        Err(eon_zip_core::Error::WrongPassword) => {
            *lock(&state.pending) = Some(path.to_path_buf());
            Ok(json!({ "password_for": name_of(path), "wrong": true }))
        }
        // A damaged .eonz: offer the repair its recovery data allows.
        Err(eon_zip_core::Error::Damaged(why))
            if Format::from_extension(&name_of(path)) == Some(Format::Eonz) =>
        {
            *lock(&state.damaged) = Some(path.to_path_buf());
            Ok(json!({ "damaged": name_of(path), "why": why }))
        }
        Err(e) => Err(e.into()),
    }
}

#[tauri::command(async)]
fn open_archive(app: tauri::AppHandle, state: State<'_>) -> Result<Value, Failure> {
    use tauri_plugin_dialog::DialogExt;
    let Some(path) = app
        .dialog()
        .file()
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok())
    else {
        return Ok(Value::Null);
    };
    open_path(&state, &path, None)
}

#[tauri::command(async)]
fn open_with_password(state: State<'_>, password: String) -> Result<Value, Failure> {
    // An open archive whose entries are encrypted (a ZIP lists names freely).
    if let Some(a) = lock(&state.archive).as_mut() {
        if lock(&state.pending).is_none() {
            a.set_password(Some(&password));
            return Ok(json!({ "archive": archive_view(a) }));
        }
    }
    let Some(path) = lock(&state.pending).clone() else {
        return Err(failure("format", "nothing is waiting for a password"));
    };
    open_path(&state, &path, Some(&password))
}

#[tauri::command(async)]
fn close_archive(state: State<'_>) {
    *lock(&state.archive) = None;
    *lock(&state.pending) = None;
}

#[tauri::command(async)]
fn archive(state: State<'_>) -> Value {
    lock(&state.archive)
        .as_ref()
        .map_or(Value::Null, archive_view)
}

/// A preview: text (up to 256 KiB) or a picture (up to 12 MiB) as a data address.
#[tauri::command(async)]
fn peek(state: State<'_>, index: usize) -> Result<Value, Failure> {
    use base64::Engine as _;
    let guard = lock(&state.archive);
    let a = guard
        .as_ref()
        .ok_or_else(|| failure("format", "no archive"))?;
    let e = a
        .entries
        .get(index)
        .ok_or_else(|| failure("format", "no such entry"))?;
    let ext = e
        .name
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let image = match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        // Anything else, SVG included (it can carry script), is shown as text.
        _ => None,
    };
    if let Some(mime) = image {
        if e.size > 12 << 20 {
            return Ok(json!({ "kind": "large" }));
        }
        let bytes = a.peek(index, 12 << 20)?;
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(json!({ "kind": "image", "src": format!("data:{mime};base64,{data}") }));
    }
    let bytes = a.peek(index, 256 * 1024)?;
    let sample = &bytes[..bytes.len().min(4096)];
    let binary = sample.contains(&0)
        || std::str::from_utf8(sample).is_err() && sample.iter().filter(|b| **b < 9).count() > 4;
    if binary {
        return Ok(json!({ "kind": "binary" }));
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Ok(json!({ "kind": "text", "text": text, "cut": e.size > bytes.len() as u64 }))
}

#[derive(Debug, Deserialize)]
struct PlanArgs {
    only: Option<Vec<usize>>,
    base: Option<String>,
    conflict: Option<Conflict>,
    flatten: Option<bool>,
}

fn destination_of(state: &App, a: &Archive) -> PathBuf {
    lock(&state.destination)
        .clone()
        .or_else(|| a.path.parent().map(Path::to_path_buf))
        .unwrap_or_default()
}

fn make_plan(state: &App) -> Result<Value, Failure> {
    let guard = lock(&state.archive);
    let a = guard
        .as_ref()
        .ok_or_else(|| failure("format", "no archive"))?;
    let dest = destination_of(state, a);
    let plan = a.plan(&dest, &lock(&state.how));
    Ok(landing(&plan, &dest))
}

#[tauri::command(async)]
fn plan_extract(state: State<'_>, args: PlanArgs) -> Result<Value, Failure> {
    {
        let mut how = lock(&state.how);
        *how = Extract {
            only: args.only.filter(|o| !o.is_empty()),
            base: args.base.filter(|b| !b.is_empty()),
            conflict: args.conflict.unwrap_or_default(),
            flatten: args.flatten.unwrap_or(false),
            ..Extract::default()
        };
    }
    make_plan(&state)
}

#[tauri::command(async)]
fn change_destination(app: tauri::AppHandle, state: State<'_>) -> Result<Value, Failure> {
    use tauri_plugin_dialog::DialogExt;
    if let Some(folder) = app
        .dialog()
        .file()
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
    {
        *lock(&state.destination) = Some(folder);
    }
    make_plan(&state)
}

/// Run `work` on a blocking thread, with progress (ten updates a second at
/// most, as `progress` events) and a stop switch. The outcome is the command's
/// own reply: a result that only travelled as an event could arrive late or not
/// at all, and the window must never wait on one to know an operation ended.
async fn run_op(
    app: tauri::AppHandle,
    state: Arc<App>,
    op: &'static str,
    work: impl FnOnce(&(dyn Fn(&Progress) + Send + Sync), &Cancel) -> Result<Value, Failure>
        + Send
        + 'static,
) -> Result<Value, Failure> {
    let cancel = Cancel::default();
    {
        let mut busy = lock(&state.busy);
        if busy.is_some() {
            return Err(failure("busy", "something else is running"));
        }
        *busy = Some(cancel.clone());
    }
    let done_state = Arc::clone(&state);
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let last = Mutex::new(
            Instant::now()
                .checked_sub(Duration::from_secs(1))
                .unwrap_or_else(Instant::now),
        );
        let progress = move |p: &Progress| {
            let mut at = lock(&last);
            if at.elapsed() >= Duration::from_millis(100) || p.done >= p.total {
                *at = Instant::now();
                let _ = app.emit(
                    "progress",
                    json!({ "op": op, "done": p.done, "total": p.total, "name": p.name }),
                );
            }
        };
        work(&progress, &cancel)
    })
    .await;
    *lock(&done_state.busy) = None;
    outcome.map_err(|e| failure("disk", e.to_string()))?
}

#[tauri::command]
async fn extract(
    app: tauri::AppHandle,
    state: State<'_>,
    allow_large: bool,
) -> Result<Value, Failure> {
    let state_arc = Arc::clone(&state);
    run_op(app, Arc::clone(&state), "extract", move |progress, cancel| {
        let guard = lock(&state_arc.archive);
        let a = guard
            .as_ref()
            .ok_or_else(|| failure("format", "no archive"))?;
        let dest = destination_of(&state_arc, a);
        let mut how = lock(&state_arc.how).clone();
        how.allow_large = allow_large;
        let plan = a.plan(&dest, &how);
        let report = a.extract(&plan, progress, cancel)?;
        *lock(&state_arc.result) = Some(plan.root.clone());
        Ok(
            json!({ "files": report.files, "folders": report.folders, "bytes": report.bytes, "where": name_of(&plan.root) }),
        )
    })
    .await
}

#[tauri::command]
async fn test(app: tauri::AppHandle, state: State<'_>) -> Result<Value, Failure> {
    let state_arc = Arc::clone(&state);
    run_op(app, Arc::clone(&state), "test", move |progress, cancel| {
        let guard = lock(&state_arc.archive);
        let a = guard
            .as_ref()
            .ok_or_else(|| failure("format", "no archive"))?;
        let report = a.test(progress, cancel)?;
        Ok(json!({
            "files": report.files,
            "bytes": report.bytes,
            "failed": report.failed.iter().map(|(n, why)| json!({ "name": n, "why": why })).collect::<Vec<_>>(),
        }))
    })
    .await
}

/// `name.eonz` → `name (repaired).eonz` beside it, never over an existing file.
fn repaired_path(path: &Path) -> PathBuf {
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut n = 1;
    loop {
        let name = if n == 1 {
            format!("{stem} (repaired).eonz")
        } else {
            format!("{stem} (repaired {n}).eonz")
        };
        let p = dir.join(name);
        if !p.exists() {
            return p;
        }
        n += 1;
    }
}

/// Repair the damaged `.eonz` that was just opened, into a copy beside it, and open the
/// copy. The original is never changed.
#[tauri::command]
async fn repair(app: tauri::AppHandle, state: State<'_>) -> Result<Value, Failure> {
    let path = lock(&state.damaged)
        .clone()
        .ok_or_else(|| failure("format", "nothing to repair"))?;
    let out = repaired_path(&path);
    let state_arc = Arc::clone(&state);
    run_op(
        app,
        Arc::clone(&state),
        "repair",
        move |_progress, cancel| {
            let r = eon_zip_core::eonz::repair(&path, &out, cancel)?;
            let opened = if r.whole && r.damaged > 0 {
                *lock(&state_arc.damaged) = None;
                *lock(&state_arc.result) = Some(out.clone());
                open_path(&state_arc, &out, None).ok()
            } else {
                None
            };
            Ok(json!({
                "damaged": r.damaged,
                "repaired": r.repaired,
                "whole": r.whole,
                "bytes": r.damaged * r.shard,
                "name": name_of(&out),
                "opened": opened,
            }))
        },
    )
    .await
}

#[tauri::command(async)]
fn cancel(state: State<'_>) {
    if let Some(c) = lock(&state.busy).as_ref() {
        c.stop();
    }
}

fn add_sources(state: &App, paths: Vec<PathBuf>) -> Value {
    let mut s = lock(&state.sources);
    for p in paths {
        if !s.contains(&p) {
            s.push(p);
        }
    }
    sources_view(&s, lock(&state.output).as_deref())
}

#[tauri::command(async)]
fn pick_sources(app: tauri::AppHandle, state: State<'_>) -> Value {
    use tauri_plugin_dialog::DialogExt;
    let picked: Vec<PathBuf> = app
        .dialog()
        .file()
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .collect();
    add_sources(&state, picked)
}

#[tauri::command(async)]
fn pick_source_folder(app: tauri::AppHandle, state: State<'_>) -> Value {
    use tauri_plugin_dialog::DialogExt;
    let picked: Vec<PathBuf> = app
        .dialog()
        .file()
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
        .into_iter()
        .collect();
    add_sources(&state, picked)
}

#[tauri::command(async)]
fn remove_source(state: State<'_>, index: usize) -> Value {
    let mut s = lock(&state.sources);
    if index < s.len() {
        s.remove(index);
    }
    sources_view(&s, lock(&state.output).as_deref())
}

#[tauri::command(async)]
fn clear_sources(state: State<'_>) {
    lock(&state.sources).clear();
    *lock(&state.output) = None;
}

#[tauri::command(async)]
fn pick_output(app: tauri::AppHandle, state: State<'_>) -> Value {
    use tauri_plugin_dialog::DialogExt;
    if let Some(folder) = app
        .dialog()
        .file()
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
    {
        *lock(&state.output) = Some(folder);
    }
    sources_view(&lock(&state.sources), lock(&state.output).as_deref())
}

#[derive(Debug, Deserialize)]
struct CreateArgs {
    name: String,
    settings: Settings,
    split_mb: Option<u64>,
}

/// A file name the person typed, made safe for every system.
fn clean_name(name: &str) -> String {
    let n: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let n = n.trim().trim_end_matches('.').to_owned();
    if n.is_empty() {
        "archive".into()
    } else {
        n
    }
}

fn unique(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let name = name_of(&path);
    let (stem, ext) = match Format::from_extension(&name) {
        Some(f) => {
            let ext = format!(".{}", f.extension());
            (name.trim_end_matches(ext.as_str()).to_owned(), ext)
        }
        None => (name.clone(), String::new()),
    };
    (1..u32::MAX)
        .map(|n| path.with_file_name(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .unwrap_or(path)
}

#[tauri::command]
async fn create(
    app: tauri::AppHandle,
    state: State<'_>,
    args: CreateArgs,
) -> Result<Value, Failure> {
    let sources = lock(&state.sources).clone();
    if sources.is_empty() {
        return Err(failure("format", "nothing to put in the archive"));
    }
    let folder = lock(&state.output)
        .clone()
        .or_else(|| sources[0].parent().map(Path::to_path_buf))
        .unwrap_or_default();
    let mut settings = args.settings;
    settings.split = args.split_mb.filter(|m| *m > 0).map(|m| m << 20);
    let target = unique(folder.join(format!(
        "{}.{}",
        clean_name(&args.name),
        settings.format.extension()
    )));
    let state_arc = Arc::clone(&state);
    run_op(app, Arc::clone(&state), "create", move |progress, cancel| {
        let made = eon_zip_core::create(&sources, &target, &settings, progress, cancel)?;
        let size: u64 = made
            .iter()
            .filter_map(|p| std::fs::metadata(p).ok())
            .map(|m| m.len())
            .sum();
        *lock(&state_arc.result) = made.first().cloned();
        Ok(json!({ "name": made.first().map(|p| name_of(p)), "parts": made.len(), "size": size }))
    })
    .await
}

#[tauri::command]
async fn convert(
    app: tauri::AppHandle,
    state: State<'_>,
    settings: Settings,
) -> Result<Value, Failure> {
    let target = {
        let guard = lock(&state.archive);
        let a = guard
            .as_ref()
            .ok_or_else(|| failure("format", "no archive"))?;
        let folder = a.path.parent().map(Path::to_path_buf).unwrap_or_default();
        unique(folder.join(format!(
            "{}.{}",
            archive_stem(&a.path),
            settings.format.extension()
        )))
    };
    let state_arc = Arc::clone(&state);
    run_op(
        app,
        Arc::clone(&state),
        "convert",
        move |progress, cancel| {
            let guard = lock(&state_arc.archive);
            let a = guard
                .as_ref()
                .ok_or_else(|| failure("format", "no archive"))?;
            let made = eon_zip_core::convert(a, &target, &settings, progress, cancel)?;
            *lock(&state_arc.result) = made.first().cloned();
            Ok(json!({ "name": made.first().map(|p| name_of(p)), "parts": made.len() }))
        },
    )
    .await
}

#[tauri::command]
async fn hash_pick(
    app: tauri::AppHandle,
    state: State<'_>,
    algorithms: Vec<Algorithm>,
) -> Result<Value, Failure> {
    use tauri_plugin_dialog::DialogExt;
    let dialog = app.clone();
    let picked: Vec<PathBuf> = tauri::async_runtime::spawn_blocking(move || {
        dialog
            .dialog()
            .file()
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .collect()
    })
    .await
    .unwrap_or_default();
    if picked.is_empty() {
        return Ok(Value::Null);
    }
    run_op(app, Arc::clone(&state), "hash", move |progress, cancel| {
        let lines = eon_zip_core::hash::files(&picked, &algorithms, progress, cancel)?;
        Ok(json!(lines
            .iter()
            .map(|l| json!({
                "name": name_of(&l.path),
                "size": l.size,
                "sums": l.sums.iter().map(|(a, v)| json!({ "algo": a.name(), "value": v })).collect::<Vec<_>>(),
            }))
            .collect::<Vec<_>>()))
    })
    .await
}

#[tauri::command(async)]
fn show_result(state: State<'_>) -> Result<(), Failure> {
    let path = lock(&state.result)
        .clone()
        .ok_or_else(|| failure("not_found", "nothing to show"))?;
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| failure("open", e.to_string()))
}

#[tauri::command(async)]
fn save_settings(state: State<'_>, theme: String, language: String) {
    let mut p = lock(&state.prefs);
    p.theme = theme;
    p.language = language;
    p.save(&state.data);
}

#[tauri::command(async)]
fn set_menu(state: State<'_>, enabled: bool) -> Result<bool, Failure> {
    if enabled {
        let lang = language(&state);
        shell::install(&|k| text(k, &lang)).map_err(|e| failure("disk", e))?;
    } else {
        shell::remove();
    }
    Ok(shell::installed())
}

// ---- the window ------------------------------------------------------------------------

fn show(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// What a set of paths asks for: an archive to open, or files for a new one.
fn take(app: &tauri::AppHandle, state: &App, args: &[String]) {
    let mut extract = false;
    let mut new = false;
    let mut paths = Vec::new();
    for a in args.iter().skip(1) {
        match a.as_str() {
            "--extract" => extract = true,
            "--new" => new = true,
            other if !other.starts_with("--") => {
                let p = PathBuf::from(other);
                if p.exists() {
                    paths.push(p);
                }
            }
            _ => {}
        }
    }
    if paths.is_empty() {
        return;
    }
    hand_over(app, state, paths, new, extract);
}

fn is_archive(p: &Path) -> bool {
    p.is_file()
        && format::head(p)
            .ok()
            .and_then(|h| format::detect(&h, &eon_zip_core::volume::joined_name(p)))
            .is_some()
}

fn hand_over(app: &tauri::AppHandle, state: &App, paths: Vec<PathBuf>, new: bool, extract: bool) {
    if !new && paths.len() == 1 && is_archive(&paths[0]) {
        let outcome = open_path(state, &paths[0], None);
        if extract {
            *lock(&state.start) = Some("extract".into());
        }
        let _ = app.emit(
            "opened",
            json!({ "outcome": outcome.ok(), "extract": extract }),
        );
    } else {
        let view = add_sources(state, paths);
        *lock(&state.start) = Some("new".into());
        let _ = app.emit("sources", view);
    }
}

fn main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    #[allow(unused_mut)]
    let mut builder =
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
            .title("EON Zip")
            .inner_size(1180.0, 760.0)
            .min_inner_size(820.0, 540.0)
            .decorations(false)
            .shadow(true)
            .visible(true);
    #[cfg(debug_assertions)]
    if let Ok(extra) = std::env::var("EON_WEBVIEW_ARGS") {
        builder = builder.additional_browser_args(&format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection {extra}"
        ));
    }
    let window = builder.build()?;
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::DragDrop(
            tauri::DragDropEvent::Enter { .. } | tauri::DragDropEvent::Over { .. },
        ) => {
            let _ = handle.emit("drag", true);
        }
        tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Leave) => {
            let _ = handle.emit("drag", false);
        }
        tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            let _ = handle.emit("drag", false);
            let state = handle.state::<Arc<App>>();
            hand_over(&handle, &state, paths.clone(), false, false);
        }
        tauri::WindowEvent::CloseRequested { .. } => {
            if let Some(c) = lock(&handle.state::<Arc<App>>().busy).as_ref() {
                c.stop();
            }
        }
        _ => {}
    });
    Ok(())
}

fn window(args: Vec<String>) {
    let data = data_dir();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            show(app);
            let state = app.state::<Arc<App>>();
            take(app, &state, &args);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let handle = app.handle().clone();
            let state = Arc::new(App {
                prefs: Mutex::new(Prefs::load(&data)),
                data: data.clone(),
                ..App::default()
            });
            app.manage(Arc::clone(&state));
            take(&handle, &state, &args);
            main_window(&handle)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            strings,
            boot,
            open_archive,
            open_with_password,
            close_archive,
            archive,
            peek,
            plan_extract,
            change_destination,
            extract,
            test,
            cancel,
            pick_sources,
            pick_source_folder,
            remove_source,
            clear_sources,
            pick_output,
            create,
            convert,
            hash_pick,
            show_result,
            repair,
            save_settings,
            set_menu,
        ])
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|_, _| {}),
        Err(e) => {
            eprintln!("EON Zip could not start: {e}");
            std::process::exit(1);
        }
    }
}

// ---- the command line -------------------------------------------------------------------

fn human(bytes: u64) -> String {
    let units = ["B", "KB", "MB", "GB", "TB"];
    let mut v = bytes as f64;
    let mut i = 0;
    while v >= 1024.0 && i < units.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{bytes} B")
    } else {
        format!("{v:.1} {}", units[i])
    }
}

// One match over the five subcommands, each short and read top to bottom.
#[allow(clippy::too_many_lines)]
fn cli(args: &[String]) -> i32 {
    let mut password = None;
    let mut level = Level::Normal;
    let mut recovery = Settings::default().recovery_percent;
    let mut rest: Vec<&str> = Vec::new();
    let mut it = args.iter().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "-p" | "--password" => password = it.next().map(String::as_str),
            "--level" => {
                level = match it.next().map(String::as_str) {
                    Some("store") => Level::Store,
                    Some("fastest") => Level::Fastest,
                    Some("fast") => Level::Fast,
                    Some("maximum") => Level::Maximum,
                    Some("ultra") => Level::Ultra,
                    _ => Level::Normal,
                }
            }
            "--recovery" => {
                recovery = it
                    .next()
                    .and_then(|v| v.trim_end_matches('%').parse::<u8>().ok())
                    .map_or(recovery, |v| v.min(100));
            }
            other => rest.push(other),
        }
    }
    let quiet = |_: &Progress| {};
    let cancel = Cancel::default();
    let fail = |e: &eon_zip_core::Error| {
        eprintln!("{}: {e}", e.code());
        1
    };
    match rest.as_slice() {
        ["list", file] => match Archive::open(Path::new(file), password, None) {
            Ok(a) => {
                println!(
                    "{} · {} · {} entries",
                    a.format.name(),
                    file,
                    a.entries.len()
                );
                if let Some(enc) = &a.encoding {
                    println!("names read as {enc}");
                }
                for e in &a.entries {
                    println!(
                        "{:>12}  {}{}",
                        if e.is_dir {
                            "folder".into()
                        } else {
                            human(e.size)
                        },
                        e.name,
                        if e.encrypted { "  (encrypted)" } else { "" }
                    );
                }
                0
            }
            Err(e) => fail(&e),
        },
        ["extract", file, dest @ ..] => match Archive::open(Path::new(file), password, None) {
            Ok(a) => {
                let dest = dest.first().map_or_else(
                    || a.path.parent().map(Path::to_path_buf).unwrap_or_default(),
                    PathBuf::from,
                );
                let plan = a.plan(&dest, &Extract::default());
                for (n, r) in &plan.refused {
                    eprintln!("refused {n}: {r:?}");
                }
                for (n, w) in &plan.warnings {
                    eprintln!("note {n}: {w:?}");
                }
                match a.extract(&plan, &quiet, &cancel) {
                    Ok(r) => {
                        println!(
                            "{} files, {} into {}",
                            r.files,
                            human(r.bytes),
                            plan.root.display()
                        );
                        0
                    }
                    Err(e) => fail(&e),
                }
            }
            Err(e) => fail(&e),
        },
        ["create", target, sources @ ..] if !sources.is_empty() => {
            let Some(format) = Format::from_extension(target) else {
                eprintln!("the archive's name says which format: .eonz, .7z, .zip, .tar.xz...");
                return 2;
            };
            let s = Settings {
                format,
                level,
                password: password.map(str::to_owned),
                recovery_percent: recovery,
                ..Settings::default()
            };
            let sources: Vec<PathBuf> = sources.iter().map(PathBuf::from).collect();
            match eon_zip_core::create(&sources, Path::new(target), &s, &quiet, &cancel) {
                Ok(made) => {
                    for m in made {
                        println!("{}", m.display());
                    }
                    0
                }
                Err(e) => fail(&e),
            }
        }
        ["test", file] => match Archive::open(Path::new(file), password, None)
            .and_then(|a| a.test(&quiet, &cancel))
        {
            Ok(r) if r.failed.is_empty() => {
                println!("ok: {} files, {}", r.files, human(r.bytes));
                0
            }
            Ok(r) => {
                for (n, why) in r.failed {
                    eprintln!("damaged {n}: {why}");
                }
                1
            }
            Err(e) => fail(&e),
        },
        ["repair", file, out @ ..] => {
            let file = Path::new(file);
            let out = out
                .first()
                .map_or_else(|| repaired_path(file), PathBuf::from);
            match eon_zip_core::eonz::repair(file, &out, &cancel) {
                Ok(r) if r.damaged == 0 => {
                    println!("ok: nothing is damaged");
                    0
                }
                Ok(r) if r.whole => {
                    println!(
                        "repaired {} damaged parts ({}) into {}",
                        r.damaged,
                        human(r.damaged * r.shard),
                        out.display()
                    );
                    0
                }
                Ok(r) => {
                    eprintln!(
                        "damaged: {} parts, {} could be rebuilt; too much is damaged to repair it whole",
                        r.damaged, r.repaired
                    );
                    1
                }
                Err(e) => fail(&e),
            }
        }
        ["hash", files @ ..] if !files.is_empty() => {
            let paths: Vec<PathBuf> = files.iter().map(PathBuf::from).collect();
            match eon_zip_core::hash::files(
                &paths,
                &[Algorithm::Crc32, Algorithm::Sha256, Algorithm::Blake3],
                &quiet,
                &cancel,
            ) {
                Ok(lines) => {
                    for l in lines {
                        for (a, v) in l.sums {
                            println!("{:<8} {v}  {}", a.name(), l.path.display());
                        }
                    }
                    0
                }
                Err(e) => fail(&e),
            }
        }
        _ => {
            eprintln!(
                "usage: eon-zip list|extract|create|test|repair|hash ... (see --help in the README)"
            );
            2
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let code = match args.get(1).map(String::as_str) {
        Some("--version" | "-V") => {
            println!("EON Zip {}", env!("CARGO_PKG_VERSION"));
            0
        }
        Some("--selftest") => {
            let report = selftest::run(INDEX, SCRIPT, COMMANDS);
            let ok = report.ends_with("ok\n");
            match args.get(2) {
                Some(path) => {
                    if let Err(e) = std::fs::write(path, &report) {
                        eprintln!("could not write {path}: {e}");
                        std::process::exit(2);
                    }
                }
                None => print!("{report}"),
            }
            i32::from(!ok)
        }
        Some("list" | "extract" | "create" | "test" | "repair" | "hash") => cli(&args),
        _ => {
            window(args);
            0
        }
    };
    std::process::exit(code);
}
