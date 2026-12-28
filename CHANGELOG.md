# Changelog

## [0.5.0](https://github.com/svchord/dsh-tool-gitbash/compare/v0.4.1...v0.5.0) (2026-12-28)


### Features

* support DSH 0.4.0-rc.1 ([93ac59c](https://github.com/svchord/dsh-tool-gitbash/commit/93ac59c5b0e68ba7b9e6330ceceb2af34e764b21f203425a67c54e1fdccad6f1))

## [0.4.1](https://github.com/svchord/dsh-tool-gitbash/compare/v0.4.0...v0.4.1) (2026-12-22)


### Bug Fixes

* **settings:** align probe result header icon with its label ([0823043](https://github.com/svchord/dsh-tool-gitbash/commit/082304330d6ae750b6ef1a3a9d4006ca5f74d4946fefed58562cba32fb89a00b))

## [0.4.0](https://github.com/svchord/dsh-tool-gitbash/compare/v0.3.0...v0.4.0) (2026-12-22)


### Features

* **settings:** streamline card config form and probe result ([346aa52](https://github.com/svchord/dsh-tool-gitbash/commit/346aa52a05a1188c26d6b8d9a475ede16dd5fe12b9f0416e5b3875fc3b551fe6))
  * put the manual Git Bash path field first in the config form, followed by the frequent switches and the timeout fields inline (no divider lines between config items).
  * drop the MSYSTEM row from the probe result since the status block already shows it (the report JSON and raw stdout keep it).

## [0.3.0](https://github.com/svchord/dsh-tool-gitbash/compare/v0.2.1...v0.3.0) (2026-12-21)


### Features

* harden Git Bash resolution and add diagnostics card ([1ee674f](https://github.com/svchord/dsh-tool-gitbash/commit/1ee674f34ee5d4f4a6ab51b3bda9d7e465bf66c92da3bf95c39c8911f000e445))
  * **settings:** add a Git Bash diagnostics and settings card to the plugin detail page (`plugins.bundle.config`, `view: 'page'`): a status block whose heading carries the availability tag and a copy button for the full diagnostics JSON (including host capabilities and PATH prefix) and whose body lists label/value rows (`Git Bash path`, `Source`, `MSYSTEM`, `Install root`, and a runtime summary of how many sessions are active with only problem sessions listed individually; when unavailable only `Source` and `Reason` stay visible), a plain probe via Host routes (`/api/dsh-tool-gitbash/diagnostics`, `/api/dsh-tool-gitbash/probe`, only `{ mode: 'plain' }` — no confined probe, since DSH's Windows ACL sandbox cannot run MSYS2/Git Bash), and a configuration form that shows frequent switches inline while folding manual path and timeouts under "Path & timeouts". Host capabilities stay in the diagnostics JSON; the card only shows a plain-language hint next to a control when a missing capability disables it.
  * **config:** declare all configuration fields volatile so the card edits them live; the plugin restarts its own fiber on `loader/volatile-update` and declares `settings.configure({ auto: false })` so no generated settings page is shown.
  * **discovery:** honor `DSH_GIT_BASH_PATH` and `GIT_BASH` when `bashPath` is unset; an invalid explicit path or env var now fails with its own source instead of silently falling back. Check `usr\bin\bash.exe` before `bin\bash.exe` in well-known locations.
  * **runtime:** normalize a `<root>\bin\bash.exe` launcher to `<root>\usr\bin\bash.exe` when the runtime exists, detect `MSYSTEM` (`ucrt64` → `mingw64` → `mingw32`), and compose a Git-profile `PATH` that drops other bash families.
  * **posix:** tombstone `PWD` and `OLDPWD` for child shells and decode MSYS signal exits (`signal << 8`, e.g. `3840` → `SIGTERM`) back to signals while leaving ordinary exit codes alone.


### Bug Fixes

* **tool:** keep description optional in the execution schema ([48a4f83](https://github.com/svchord/dsh-tool-gitbash/commit/48a4f836df870f3a4a63a0a9af2b8c01a1908d9aa183c56a9401853f4c72b8d7))
  * match the official bash tool's PTC-facing schema split — `description` is required only in the model-facing parameter schema (`required: ['description', 'command']`) and stays optional for execution validation and replay, so nested `run_code` programs calling `tools.bash({ command })` are accepted.
* **executor:** keep plain exit codes such as `exit 143` untouched when normalizing Windows exit statuses.

## [0.2.1](https://github.com/svchord/dsh-tool-gitbash/compare/v0.2.0...v0.2.1) (2026-12-17)


### Bug Fixes

* **ci:** approve native build scripts for pnpm install ([cc31c34](https://github.com/svchord/dsh-tool-gitbash/commit/cc31c3402bfbdaea41632fbe2aac249dbb4021afe650b90d2fc9709a177582ab))
* **ci:** exempt DSH rc packages from release-age policy ([c3bc678](https://github.com/svchord/dsh-tool-gitbash/commit/c3bc6781350ec2aa6f4651e07257ddec675c0c07ab7ec13644be7d8b1a4082dd))
