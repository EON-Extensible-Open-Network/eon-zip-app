<!--
SPDX-License-Identifier: GPL-3.0-or-later
SPDX-FileCopyrightText: 2026 EON contributors
-->

# Changelog

## v0.0.2 — 1 December 2026

**Windows: the publisher is named.** The executable's version information says
`EON contributors` (it said `eon`), with the licence as its copyright: the metadata
SmartScreen and Defender read, and the metadata SignPath Foundation's signing will enforce.
The release workflow can now sign the Windows file through SignPath Foundation; it stays
off, and the file unsigned, until the application is accepted (eon-docs
`docs/signpath.md`). The release notes say what Windows shows for an unsigned file and how
to check one.

**`eon-zip-core` v0.0.2:** `sevenz-rust2` 0.21, which fixes a path traversal in its
`decompress` helper. EON Zip never called that helper (the core's `safe.rs` decides
where every entry goes), so it was not exposed; the vulnerable code is now out of the
build.

## v0.0.1 — 28 November 2026

**`.eonz`, EON Zip's own format** (plan madde 49i, the owner's request), over
`eon-zip-core` v0.0.1:

- **Make:** EONZ is the first choice in the Create and Convert sheets, with recovery data
  (none, 5, 10 or 20 %); a password always hides the names. The note under the format says
  plainly that only EON Zip opens it, so 7z or ZIP is what to send to others. 7z stays the
  default.
- **Open:** a damaged `.eonz` says so and offers **Repair**: a repaired copy is written
  beside it (`name (repaired).eonz`), the original is left as it is, and the copy opens.
- **Double-click:** with the right-click menu installed, `.eonz` files open in EON Zip and
  are labelled "EON Zip archive" (under the person's own key, removed with the menu).
- **Command line:** `eon-zip create x.eonz …` (`--recovery 10`), and
  `eon-zip repair x.eonz [out]`.

Checked here: a folder with a text file, its copy and 2 MB of random data made into a
password-locked `.eonz` with 10 % recovery data (2.32 MB; the 7z is 2.05 MB, the
difference being the recovery data); 20 KB of it damaged on purpose; `test` names the
damaged file; `repair` rebuilds it byte for byte; extraction matches the originals.

## v0.0.0 — 22 November 2026

The first version (plan madde 49), over `eon-zip-core` v0.0.0: open, browse, preview,
extract with the landing, test, make, convert, checksums; the right-click menu on Windows;
a command line; English and Turkish.
