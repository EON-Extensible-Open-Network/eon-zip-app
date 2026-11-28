// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 EON contributors
//
// Additional permission under GNU GPL version 3 section 7:
// see LICENSE-EXCEPTION.md (EON Module ABI Exception 1.0).

//! `--selftest`: what a machine can check about the binary it is given,
//! including real archives made, read back and compared, and the path rules
//! against the shapes of the 7-Zip and WinRAR traversal attacks. CI runs it on
//! the binary it is about to publish.

use crate::checks;
use eon_zip_core::safe::{self, Refusal};
use eon_zip_core::{Archive, Cancel, Extract, Format, Settings};
use std::fmt::Write as _;

fn rules() -> Vec<String> {
    let mut problems = Vec::new();
    for name in [
        "../x",
        "..\\..\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\x.lnk",
        ".. /x",
        "/etc/x",
        "C:\\Windows\\x",
        "\\\\server\\x",
    ] {
        if !matches!(
            safe::entry_path(name),
            Err(Refusal::Climbs | Refusal::Absolute)
        ) {
            problems.push(format!("{name:?} was not refused"));
        }
    }
    if !safe::warnings("fatura.pdf.exe").contains(&safe::Warning::DoubleExtension) {
        problems.push("a disguised program was not named".into());
    }
    problems
}

fn round_trip() -> Vec<String> {
    let dir = std::env::temp_dir().join(format!("eon-zip-selftest-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let src = dir.join("Klasör");
    if std::fs::create_dir_all(src.join("iç")).is_err() {
        return vec!["could not make a folder to test in".into()];
    }
    let body = (0..2000).fold(String::new(), |mut s, i| {
        let _ = writeln!(s, "satır {i} ğüşıöç");
        s
    });
    let _ = std::fs::write(src.join("iç/metin.txt"), &body);
    let _ = std::fs::write(src.join("boş.txt"), b"");
    let mut problems = Vec::new();
    for (format, password) in [
        (Format::Eonz, Some("parola ğ")),
        (Format::SevenZ, Some("parola ğ")),
        (Format::Zip, Some("parola 1")),
        (Format::TarXz, None),
    ] {
        let target = dir.join(format!("deneme.{}", format.extension()));
        let s = Settings {
            format,
            password: password.map(str::to_owned),
            ..Settings::default()
        };
        if let Err(e) = eon_zip_core::create(
            std::slice::from_ref(&src),
            &target,
            &s,
            &|_| {},
            &Cancel::default(),
        ) {
            problems.push(format!("{}: create: {e}", format.name()));
            continue;
        }
        let a = match Archive::open(&target, password, None) {
            Ok(a) => a,
            Err(e) => {
                problems.push(format!("{}: open: {e}", format.name()));
                continue;
            }
        };
        let dest = dir.join(format!("out-{}", format.extension()));
        let plan = a.plan(&dest, &Extract::default());
        if let Err(e) = a.extract(&plan, &|_| {}, &Cancel::default()) {
            problems.push(format!("{}: extract: {e}", format.name()));
            continue;
        }
        let back = std::fs::read_to_string(dest.join("Klasör/iç/metin.txt")).unwrap_or_default();
        if back != body {
            problems.push(format!(
                "{}: the text did not come back the same",
                format.name()
            ));
        }
        match a.test(&|_| {}, &Cancel::default()) {
            Ok(r) if r.failed.is_empty() => {}
            Ok(r) => problems.push(format!("{}: test found {:?}", format.name(), r.failed)),
            Err(e) => problems.push(format!("{}: test: {e}", format.name())),
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    problems
}

pub fn run(index: &str, script: &str, commands: &[&str]) -> String {
    let mut report = format!("EON Zip {} self-test\n", env!("CARGO_PKG_VERSION"));
    let mut failed = false;
    let mut section = |name: &str, problems: Vec<String>| {
        if problems.is_empty() {
            let _ = writeln!(report, "  ok    {name}");
        } else {
            failed = true;
            for p in problems {
                let _ = writeln!(report, "  FAIL  {name}: {p}");
            }
        }
    };
    section(
        "strings (en, tr)",
        checks::catalogue_problems(crate::EN, crate::TR),
    );
    section("interface", checks::ui_problems(index, script));
    section("commands", checks::unknown_commands(script, commands));
    let conf: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap_or_default();
    let wanted = env!("CARGO_PKG_VERSION")
        .split('-')
        .next()
        .unwrap_or_default();
    section(
        "version",
        if conf["version"] == wanted {
            Vec::new()
        } else {
            vec![format!(
                "tauri.conf.json says {}, the build is {}",
                conf["version"],
                env!("CARGO_PKG_VERSION")
            )]
        },
    );
    section("path rules (the 7-Zip and WinRAR attack shapes)", rules());
    section(
        "real archives (.eonz and 7z with a password, ZIP AES-256, TAR.XZ)",
        round_trip(),
    );
    report.push_str(if failed { "FAILED\n" } else { "ok\n" });
    report
}
