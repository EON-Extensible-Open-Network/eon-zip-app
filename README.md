<!--
SPDX-License-Identifier: GPL-3.0-or-later
SPDX-FileCopyrightText: 2026 EON contributors
-->

# EON Zip

An archiver that aims to leave nothing 7-Zip or WinRAR can do that it cannot, and adds
what neither does (plan madde 49). Free, open source, no account, no telemetry, no nag.

![The landing: where it goes and what was refused, before anything is written](docs/screenshots/landing-hostile.png)

The archive work is [`eon-zip-core`](https://github.com/EON-Extensible-Open-Network/eon-zip-core),
pinned here by git rev. This repository is the window and the command line over it. Every
capability of 7-Zip and WinRAR, and where EON Zip stands on each, is in
[`eon-docs/zip/parity.md`](https://github.com/EON-Extensible-Open-Network/eon-docs/blob/main/zip/parity.md).

## The window

- **Open** an archive by button, drop, *Open with*, or the right-click menu; browse its
  folders with a breadcrumb, find any name in it, select several (Shift, Ctrl, Ctrl+A),
  and **preview** text and pictures without extracting.
- **The landing:** before anything is written, the window says where it lands
  ("Downloads › Proje Şirketi"), names programs and disguised files inside, and lists
  what it refuses to write: names that try to climb out of the folder, absolute paths,
  links. An archive bomb needs a second, explicit yes.
- **Make an archive** from files and folders: 7z, ZIP, TAR.XZ, TAR.ZST; six levels; a
  password (7z hides the names too); split into parts; a ZIP comment. A ZIP password
  that 7-Zip cannot open (letters like ğ, é) is warned about.
- **Test**, **Convert** to another format, **Checksums** (CRC-32, MD5, SHA-1, SHA-256,
  SHA-512, BLAKE3, XXH64).
- **The right-click menu** on Windows, per user, added and removed in Settings.
- English and Turkish, dark and light, the keyboard throughout.

## The command line

```
eon-zip list ARCHIVE [-p PASSWORD]
eon-zip extract ARCHIVE [FOLDER] [-p PASSWORD]
eon-zip create ARCHIVE FILE... [-p PASSWORD] [--level store|fastest|fast|normal|maximum|ultra]
eon-zip test ARCHIVE [-p PASSWORD]
eon-zip hash FILE...
eon-zip --selftest [REPORT]
```

The name given to `create` says the format (`.7z`, `.zip`, `.tar.xz`...). A release build
on Windows has no console of its own: its output shows when redirected (`> out.txt`).

## Not yet

RAR, ISO, CAB, DMG and the other formats only 7-Zip reads arrive in v0.0.1, through 7-Zip
itself. Creating RAR is not possible for anyone but RARLAB.

## Checks

```
cargo test
cargo build && target/debug/eon-zip --selftest
node tools/ui-check.mjs --app target/debug/eon-zip.exe --shots shots   # Windows
```

Licence: `GPL-3.0-or-later` with the EON Module ABI Exception (`LICENSE-EXCEPTION.md`).

## Code signing policy

Windows releases are to carry **free code signing provided by
[SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org)**. The application is pending; until it is
accepted the files are unsigned, Windows may warn about them, and `SHA256SUMS.txt` in each
release is how to check a download.

- **Committers and reviewers:** [SadikArici42](https://github.com/SadikArici42), the
  maintainer. A change from anyone else is reviewed before it is merged.
- **Approvers:** [SadikArici42](https://github.com/SadikArici42) approves every signing
  request by hand.
- **What is signed:** only EON's own executables, built by this repository's `release`
  workflow on GitHub-hosted runners from a tagged commit. Third-party libraries shipped
  beside them are not signed by us.
- **Privacy:** this program will not transfer any information to other networked systems
  unless specifically requested by the user or the person installing or operating it. No
  telemetry, no analytics. It makes no network request at all.
