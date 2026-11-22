<!--
SPDX-License-Identifier: GPL-3.0-or-later
SPDX-FileCopyrightText: 2026 EON contributors
-->

# Contributing to EON Zip

The organisation-wide guide,
[`.github/CONTRIBUTING.md`](https://github.com/EON-Extensible-Open-Network/.github/blob/main/CONTRIBUTING.md),
applies: DCO sign-off (`git commit -s`), Conventional Commits (`feat(window): ...`,
`fix(cli): ...`). By contributing you license your work under `GPL-3.0-or-later` with the
EON Module ABI Exception.

- **Archive work belongs in `eon-zip-core`**; this repository is the window and the
  command line.
- **Every string in both languages** (`src-tauri/i18n/en.json`, `tr.json`); `--selftest`
  fails otherwise.
- **A new command is registered twice:** in `generate_handler!` and in `COMMANDS`.
- **The interface never holds a path.** It is handed names and entry numbers.
- **Look at it.** A change to the window comes with what `tools/ui-check.mjs --shots`
  produced, before and after.
- **No telemetry** (madde 36).
