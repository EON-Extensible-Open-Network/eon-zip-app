// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 EON contributors
//
// Additional permission under GNU GPL version 3 section 7:
// see LICENSE-EXCEPTION.md (EON Module ABI Exception 1.0).

//! The right-click menu in Windows' file manager: "Extract with EON Zip" on
//! archives, "Make an archive with EON Zip" on any file or folder.
//!
//! Written under the person's own registry key (`HKCU\Software\Classes`), so it
//! needs no administrator rights and touches no one else's account. Windows 11
//! shows these entries under "Show more options"; its top-level menu needs a
//! signed package, which waits for EON's signing keys (plan madde 30, 49g).
//! `EON_ZIP_REG_ROOT` moves everything under another key, for tests.

/// Archive extensions that get "Extract".
#[cfg(windows)]
pub const ARCHIVES: &[&str] = &[
    ".eonz", ".zip", ".7z", ".tar", ".gz", ".tgz", ".bz2", ".tbz2", ".xz", ".txz", ".zst", ".tzst",
    ".001",
];

#[cfg(windows)]
fn root() -> String {
    std::env::var("EON_ZIP_REG_ROOT").unwrap_or_else(|_| r"Software\Classes".into())
}

/// The keys this program writes, and the command line each runs.
#[cfg(windows)]
fn entries(exe: &str) -> Vec<(String, &'static str, String)> {
    let r = root();
    let mut out = Vec::new();
    for ext in ARCHIVES {
        out.push((
            format!(r"{r}\SystemFileAssociations\{ext}\shell\EONZip.Extract"),
            "menu.extract",
            format!("\"{exe}\" --extract \"%1\""),
        ));
        out.push((
            format!(r"{r}\SystemFileAssociations\{ext}\shell\EONZip.Open"),
            "menu.open",
            format!("\"{exe}\" \"%1\""),
        ));
    }
    for target in ["*", "Directory"] {
        out.push((
            format!(r"{r}\{target}\shell\EONZip.Add"),
            "menu.add",
            format!("\"{exe}\" --new \"%1\""),
        ));
    }
    out
}

/// `.eonz` is EON Zip's own: with the menu, a double-click on one opens EON Zip.
/// (`EONZip.eonz` is the program id; nothing else claims the extension.)
#[cfg(windows)]
const PROG_ID: &str = "EONZip.eonz";

#[cfg(windows)]
fn associate(exe: &str, label: &dyn Fn(&str) -> String) -> Result<(), String> {
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let r = root();
    let (ext, _) = hkcu
        .create_subkey(format!(r"{r}\.eonz"))
        .map_err(|e| e.to_string())?;
    ext.set_value("", &PROG_ID).map_err(|e| e.to_string())?;
    ext.set_value("Content Type", &"application/x-eonz")
        .map_err(|e| e.to_string())?;
    let (prog, _) = hkcu
        .create_subkey(format!(r"{r}\{PROG_ID}"))
        .map_err(|e| e.to_string())?;
    prog.set_value("", &label("menu.eonzType"))
        .map_err(|e| e.to_string())?;
    let (icon, _) = prog
        .create_subkey("DefaultIcon")
        .map_err(|e| e.to_string())?;
    icon.set_value("", &format!("\"{exe}\",0"))
        .map_err(|e| e.to_string())?;
    let (cmd, _) = prog
        .create_subkey(r"shell\open\command")
        .map_err(|e| e.to_string())?;
    cmd.set_value("", &format!("\"{exe}\" \"%1\""))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(windows)]
fn dissociate() {
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let r = root();
    let _ = hkcu.delete_subkey_all(format!(r"{r}\{PROG_ID}"));
    // The extension's key only if it still points at EON Zip.
    let ours = hkcu
        .open_subkey(format!(r"{r}\.eonz"))
        .and_then(|k| k.get_value::<String, _>(""))
        .is_ok_and(|v| v == PROG_ID);
    if ours {
        let _ = hkcu.delete_subkey_all(format!(r"{r}\.eonz"));
    }
}

/// Whether the menu is there.
#[cfg(windows)]
pub fn installed() -> bool {
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    hkcu.open_subkey(format!(r"{}\*\shell\EONZip.Add", root()))
        .is_ok()
}

#[cfg(not(windows))]
pub fn installed() -> bool {
    false
}

/// Add the menu. `label` turns a string key into the words shown.
#[cfg(windows)]
pub fn install(label: &dyn Fn(&str) -> String) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.to_string_lossy().into_owned();
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    for (key, words, command) in entries(&exe) {
        let (k, _) = hkcu.create_subkey(&key).map_err(|e| e.to_string())?;
        k.set_value("MUIVerb", &label(words))
            .map_err(|e| e.to_string())?;
        k.set_value("Icon", &format!("\"{exe}\",0"))
            .map_err(|e| e.to_string())?;
        let (c, _) = k.create_subkey("command").map_err(|e| e.to_string())?;
        c.set_value("", &command).map_err(|e| e.to_string())?;
    }
    associate(&exe, label)
}

#[cfg(not(windows))]
pub fn install(_label: &dyn Fn(&str) -> String) -> Result<(), String> {
    Err("the right-click menu is added on Windows only".into())
}

/// Take the menu away again.
#[cfg(windows)]
pub fn remove() {
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    for (key, _, _) in entries("") {
        let _ = hkcu.delete_subkey_all(&key);
    }
    dissociate();
}

#[cfg(not(windows))]
pub fn remove() {}

#[cfg(all(test, windows))]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn the_menu_comes_and_goes_under_its_own_key() {
        // Never the person's real menu: a key of its own, removed after.
        let test_root = format!(r"Software\EONZipTest{}", std::process::id());
        std::env::set_var("EON_ZIP_REG_ROOT", format!(r"{test_root}\Classes"));
        assert!(!installed());
        install(&|k| k.to_owned()).unwrap();
        assert!(installed());
        let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
        let cmd: String = hkcu
            .open_subkey(format!(
                r"{test_root}\Classes\SystemFileAssociations\.7z\shell\EONZip.Extract\command"
            ))
            .unwrap()
            .get_value("")
            .unwrap();
        assert!(cmd.contains("--extract \"%1\""), "{cmd}");
        let open: String = hkcu
            .open_subkey(format!(
                r"{test_root}\Classes\EONZip.eonz\shell\open\command"
            ))
            .unwrap()
            .get_value("")
            .unwrap();
        assert!(open.ends_with(" \"%1\""), "{open}");
        let prog: String = hkcu
            .open_subkey(format!(r"{test_root}\Classes\.eonz"))
            .unwrap()
            .get_value("")
            .unwrap();
        assert_eq!(prog, "EONZip.eonz");
        remove();
        assert!(hkcu
            .open_subkey(format!(r"{test_root}\Classes\.eonz"))
            .is_err());
        assert!(!installed());
        let _ = hkcu.delete_subkey_all(&test_root);
        std::env::remove_var("EON_ZIP_REG_ROOT");
    }
}
