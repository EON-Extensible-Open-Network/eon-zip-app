<!--
SPDX-License-Identifier: GPL-3.0-or-later
SPDX-FileCopyrightText: 2026 EON contributors
-->

# Security

Report privately through GitHub's **Security → Report a vulnerability** on this
repository; the organisation-wide policy is
[`.github/SECURITY.md`](https://github.com/EON-Extensible-Open-Network/.github/blob/main/SECURITY.md).

Where entries may be written, archive bombs, the "from the internet" mark and the other
rules of extraction live in the core:
[eon-zip-core SECURITY.md](https://github.com/EON-Extensible-Open-Network/eon-zip-core/blob/main/SECURITY.md).

## The window

- **The interface has no network, no plugin and no path.** It reaches the host only
  through the commands in `src-tauri/src/main.rs`, by entry number. Pickers, dropped
  files, previews and showing results are done in Rust. CI fails the build on
  `fetch`/`XMLHttpRequest` in `src/`, on markup built from strings, and on any plugin
  permission granted to the page.
- **Previews:** text is shown as text; pictures as `data:` addresses in an `<img>`; SVG,
  which can carry script, is shown as text.
- **The right-click menu** is written only under the current user's
  `HKCU\Software\Classes`, when asked for in Settings, and removed when turned off. Tests
  use a key of their own (`EON_ZIP_REG_ROOT`) and delete it.
- **No telemetry**, checked by CI.

## Known

- Builds are not signed (no keys yet; plan madde 30, 34). Check `SHA256SUMS.txt`.
- On Windows 11 the menu entries appear under "Show more options"; the top-level menu
  needs a signed package.
