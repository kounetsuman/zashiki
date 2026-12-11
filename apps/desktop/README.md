**English** | [日本語](./README.ja.md)

# @zashiki/desktop

Tauri 2.x desktop shell. On startup it manages the Rust server (`zashiki-server`)
as a sidecar, reads `~/.zashiki/token`, and injects it into the WebView's initial
URL via `?token=` (reusing the client's existing sessionStorage mechanism as-is; for
token verification see [`crates/README.md`](../../crates/README.md)).

## Prerequisites

- Rust stable (install via `rustup`; `rustc --version` must work)
- Node 22 / pnpm (shared across the repository)

## Running (development)

```sh
pnpm install
pnpm -F @zashiki/desktop dev   # = tauri dev
```

### Isolated sandbox instance

```sh
pnpm -F @zashiki/desktop dev:sandbox
```

`dev:sandbox` (`scripts/dev-sandbox.mjs`) launches `tauri dev` against a throwaway,
isolated sandbox so you can develop against a clean instance alongside a production
app on 8790. It runs on its own dev port (8791), auto-generates color-coded orgs with
a few git-initialized repos, seeds **no** sessions (empty SESSION LIST), and leaves
real Claude on so new sessions launch Claude normally. It never touches real user data
(`~/.zashiki` / `~/.claude`); the temp sandbox is removed on exit. Edit the printed
`sandbox-spec.json` and rerun with `--config <path>` (or `ZASHIKI_SANDBOX_CONFIG`) to
change the orgs/repos. This is a dev-only affordance and is intentionally **not** part
of the published `zashiki` CLI.

`tauri dev`, via `beforeDevCommand`, runs `cargo build` for the Rust server and
starts the Vite dev server (:5173, `VITE_ZK_SERVER=http://127.0.0.1:8790`), and the
shell then does the following:

1. Shows the window immediately (built-in loading page; startup runs in the background)
2. Checks whether the server is running at `http://127.0.0.1:8790/healthz`
3. If not running, spawns the `zashiki-server` binary in a dedicated process group
   (passing `ZK_PORT` / `ZK_TOKEN_FILE`; the server generates and writes the token on startup)
4. Reads `~/.zashiki/token` and confirms it is accepted via a real request (to detect
   a stale token; verification uses the 401/403 result against `/api/` — `GET /` is
   served statically and does not go through token verification)
5. Once ready, navigates the WebView to `http://localhost:5173/?token=…`

If startup fails, an error page (with remediation steps) is shown in the window, and
details appear on the terminal's stderr (the `[zashiki-shell +N.Ns]` progress log).
It does not return Err from setup (in Tauri v2 an Err from setup becomes an internal
panic, so it cannot unwind inside `did_finish_launching` and results in SIGABRT).

On shell exit (whether by closing the window / SIGTERM / Ctrl-C), **only the server
it spawned itself** is taken down via SIGTERM → 5s grace → SIGKILL to the process
group (it does not kill it when riding on an existing server). A Claude session
therefore outlives an app quit only when its host server keeps running — i.e. when
riding on a standalone, long-lived server — not when the shell spawned the server itself.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `ZK_PORT` | 8790 | server port (used for healthz / spawn / production initial URL) |
| `ZK_TOKEN_FILE` | `~/.zashiki/token` | location of the token file (the server generates and writes it / the sidecar reads it, also used for isolation during verification) |
| `ZK_SERVER_BIN` | `zashiki-server` in the same directory as the executable, otherwise `crates/zashiki-server/target/{release,debug}/zashiki-server` | the Rust server binary to spawn |
| `ZK_CLIENT_DIST` | distributed .app: `../Resources/client-dist` relative to the executable (bundled) / dev: `packages/client/dist` | the client dist for the server to serve statically. The sidecar passes it on spawn only when it actually exists (in dev it opens Vite:5173, so it is harmless even if not built) |
| `ZK_SHELL_URL` | dev: `http://localhost:5173` / build: `http://127.0.0.1:8790` | base of the WebView's initial URL |
| `ZK_CONFIG` | `~/.zashiki/config.json` | live-apply config file shared with the server (notification sound, update check, display language) |
| `ZK_APP_VERSION` | (injected by the shell) | the real bundle version (`app.package_info().version`) handed to the server for the update check. The server's own Cargo version stays at the `0.0.0` placeholder, so this is the only channel carrying the real version; unset / `0.0.0` (dev) disables the check |

## DevTools (WebView inspector)

The window is always built with the WebView inspector enabled. Open it from
Settings → Developer mode → "Open DevTools" (which invokes the `open_devtools`
command), or by right-clicking the window → "Inspect Element" (macOS; F12 is not
bound in WKWebView).

Tauri's `devtools` feature is enabled so the inspector is available in `tauri build`
output too (on macOS it uses private API, so it is not supported for App Store
distribution; this app ships outside the App Store (Developer ID), so there is no
practical impact).

## Edit menu (Undo / Redo)

macOS hands the menu ⌘Z / ⇧⌘Z before the WebView sees the keystroke, and the native undo
the predefined items run has no view of an in-page editor's own history — which left the
Memo and the clipboard editor unable to undo. The shell therefore replaces those two items
(`src-tauri/src/menu.rs`) with ones that forward the command to the page, where `useEditMenuHistory`
applies it to whatever holds the caret: the CodeMirror editor it belongs to, or the
browser's own history for a plain text field. The rest of the submenu keeps the predefined
items, whose native actions do the right thing. This is macOS-only: on other platforms Tauri
installs no menu, and the shell adds none, so nothing intercepts the keystroke in the first place.

## Quit log (`shell.log`)

Quitting is guarded: every quit — ⌘Q, the Quit menu item, Dock "Quit", a quit Apple Event
(including log out / restart / shut down) and the window close button — first asks the window
whether the Memo has unsaved edits and, if so, offers Save / Don't Save / Cancel, then always
asks "Quit Zashiki?", naming whatever is still running. Only a confirmed quit, a SIGTERM /
SIGINT, or a crash ends the app.

None of that appears in the UI when it goes wrong — a quit that refuses to happen just looks
like a dead close button — so every branch of the sequence, panics included, appends to
`~/Library/Logs/zashiki/shell.log`, together with how each quit was requested (keyboard,
mouse, the Apple Event's sender and reason, the close button, or the signal and its sender).
Each run logs `started (pid …)` and, when it ends normally, `exited cleanly`; a `started`
line with no `exited cleanly` before it means the previous run crashed or was killed. The
log sits beside the server's `server.log` and uses the same UTC timestamps, so the two can be
read side by side. `ZK_SHELL_LOG` redirects it. A log already over 1 MB when the shell starts is
renamed to `shell.log.1`, replacing the one before it.

The shell's other progress output goes to stderr, which is visible under `tauri dev` but
discarded when the `.app` is launched from Finder. The canonical spec is the `quit_log` and
quit-guard tests in `apps/desktop/src-tauri` (cargo test).

## Update check (GitHub Releases)

When you run an outdated bundle, the server notifies you in the NOTIFICATION panel
(and via a toast) that a newer **stable** release exists. It polls
`GET https://api.github.com/repos/kounetsuman/zashiki/releases/latest` (unauthenticated;
prereleases excluded) once on startup and then every 24h, compares the latest stable
tag against the running bundle version, and emits an `update-available:<version>`
notification when a newer version is found. Offline / non-2xx / parse failures are
skipped silently, and dev builds (version `0.0.0`) never poll.

Enabled by default. To stop the server's outbound egress to github.com, set
`updateCheck` to `false` in `~/.zashiki/config.json`:

```json
{ "updateCheck": false }
```

- Applied live: the flag is read on each poll, so toggling it takes effect without a
  restart (it is also distributed to clients via `config.sync`).
- Detection is a notice; the actual install happens only when you press **Update** (see
  below). No download runs until then.
- The canonical spec is the `update_checker` / `notifications` tests in
  `crates/zashiki-server` and `parse_config` in `src/config.rs` (cargo test).

## In-app update (direct dmg swap)

Pressing **Update** swaps the running `.app` in place with the newest signed release,
independent of Homebrew. A release that is not newer than the running version is refused. A detached helper (`setsid`) SIGTERMs the app, waits for it and
its port to free, then runs the bundled [`install.sh`](../../scripts/install.sh) in
self-update mode (`ZASHIKI_SELF_UPDATE=1`): it downloads the latest release `.dmg`,
verifies its Developer ID signature, that it is signed by the Zashiki Team ID
(`RELEASE_TEAM_ID` in `install.sh`), its notarization (`codesign` / `spctl`), and that the
app inside carries the requested version, swaps the
bundle atomically (staged copy + rename, so a failed install never leaves you without an
app), and the helper reopens it. Steps append to `~/Library/Logs/zashiki/update.log`,
which starts anew at 1 MB, keeping the one before it as `update.log.1`.

Because installation resolves the release straight from GitHub (like detection), it never
depends on the Homebrew tap being bumped. When the bundle is not writable (e.g. an
admin-only `/Applications` without rights) or the binary is not a bundled `.app` (dev /
standalone), Update falls back to opening the releases page. The canonical spec is the
`self_update` tests in `crates/zashiki-server` (cargo test).

## Build

### Distribution build (a self-contained .app)

```sh
pnpm -F @zashiki/desktop build:app
```

`build:app` (`scripts/build-app.sh`) does the following end-to-end and produces a
`Zashiki.app` that can be placed in `/Applications` and runs independently of the
development tree:

1. Builds `@zashiki/shared` and `@zashiki/client` (the client is served by a
   same-origin server, so `VITE_ZK_SERVER` is not set = it connects relative to
   `window.location.origin`)
2. Builds `zashiki-server` in release mode
3. Places the sidecar's bundled artifacts into `src-tauri/` (generated, so already
   gitignored):
   - server → `src-tauri/binaries/zashiki-server-<target-triple>` (`externalBin`
     naming convention; in the `.app` it becomes `Contents/MacOS/zashiki-server`,
     matching the sidecar's sibling lookup)
   - client dist → `src-tauri/client-dist/` (via `bundle.resources` into
     `Contents/Resources/client-dist/`)
4. `tauri build` (`target/release/bundle/macos/Zashiki.app`)

On startup the sidecar spawns the bundled `zashiki-server` and points `ZK_CLIENT_DIST`
at `Contents/Resources/client-dist` (the server serves it statically, and the WebView
opens `http://127.0.0.1:8790`). It is not wired into the root `pnpm build` (to avoid
CI load).

In CI, a `vX.Y.Z` tag push has [`.github/workflows/release.yml`](../../.github/workflows/release.yml)
place the bundled artifacts with the same `build-app.sh` (`--prepare-only`), delegate the actual
`tauri build` (`--bundles dmg`) to tauri-action, and publish `Zashiki.dmg` to a draft Release (macOS only).
The build is signed + notarized when the Apple secrets are configured, and falls back to unsigned
otherwise — see [Signing & notarization](#signing--notarization).

### Signing & notarization

Release builds are **code-signed with a Developer ID Application certificate and notarized**
when the Apple credentials are present as GitHub Actions secrets; the `.app`/`.dmg` then launch
without the Gatekeeper right-click workaround. When the secrets are absent (e.g. on a fork), the
build falls back to **unsigned** and the release still succeeds —
[`release.yml`](../../.github/workflows/release.yml) gates signing on the presence of
`APPLE_CERTIFICATE`.

During `tauri build` the Tauri bundler imports the certificate, signs the app and its bundled
`zashiki-server` sidecar (hardened runtime is on by default), notarizes via `notarytool`, and
staples the ticket; the workflow then verifies with `codesign --verify --deep --strict` and
`spctl -a -vvv`.

One-time setup (maintainer):

1. Enroll in the [Apple Developer Program](https://developer.apple.com/programs/) (paid) and
   create a **Developer ID Application** certificate. Export it from Keychain Access as a `.p12`
   (with a password), then base64-encode it: `base64 -i certificate.p12 | pbcopy`.
2. Create an **app-specific password** for your Apple ID at <https://account.apple.com> →
   Sign-In and Security, and note your 10-character **Team ID** from the Apple Developer account
   page.
3. Add these repository secrets (Settings → Secrets and variables → Actions):

   | Secret | Value |
   | --- | --- |
   | `APPLE_CERTIFICATE` | base64 of the exported `.p12` |
   | `APPLE_CERTIFICATE_PASSWORD` | password used when exporting the `.p12` |
   | `APPLE_SIGNING_IDENTITY` | `Developer ID Application: NAME (TEAMID)` (from `security find-identity -v -p codesigning`) |
   | `APPLE_ID` | Apple ID email used for notarization |
   | `APPLE_PASSWORD` | the app-specific password from step 2 |
   | `APPLE_TEAM_ID` | 10-character Team ID |

   Signing with a different Team ID also requires updating `RELEASE_TEAM_ID` in
   `scripts/install.sh`, or fresh installs refuse the new build. Already-installed apps verify
   updates with the `install.sh` bundled inside them, so they keep refusing builds from the new
   team: their users must reinstall once with the updated `install.sh`.

### Homebrew tap auto-bump

`brew install --cask kounetsuman/tap/zashiki` is served from the
[`kounetsuman/homebrew-tap`](https://github.com/kounetsuman/homebrew-tap) cask. Publishing a
`vX.Y.Z` release (promoting the draft from `release.yml`) fires
[`.github/workflows/bump-tap.yml`](../../.github/workflows/bump-tap.yml), which downloads the
published `.dmg`, computes its `sha256`, rewrites `version` + `sha256` in `Casks/zashiki.rb`,
and pushes to the tap — no hand-edit. Prereleases don't trigger it, so only stable builds reach
the tap. It needs one repository secret:

| Secret | Value |
| --- | --- |
| `HOMEBREW_TAP_TOKEN` | a PAT with `contents:write` on `kounetsuman/homebrew-tap` (the job's `GITHUB_TOKEN` can't push cross-repo) |

The cask is marked `auto_updates true`: the app updates itself via the in-app dmg swap, so
`brew upgrade` leaves it alone and never reverts a self-updated bundle. The bump therefore
only feeds a fresh `brew install`, not existing users' updates — a lagging bump no longer
blocks anyone from updating.

### Shell build that depends on the development tree

```sh
pnpm -F @zashiki/desktop build:shell            # = tauri build (no bundling)
pnpm -F @zashiki/desktop tauri build --debug --bundles app   # CI/verification equivalent
```

> `build:shell` does not stage the sidecar's bundled artifacts, so the resulting
> `.app` **assumes it is launched from the development tree** (`default_server_bin` /
> `default_client_dist` in `sidecar.rs` fall back to repository-relative outputs, so
> placing it alone in `/Applications` will not work). If you want it self-contained,
> use `build:app`.

Rust unit tests (health-check determination, token reading, URL assembly, bundled-artifact path resolution):

```sh
pnpm -F @zashiki/desktop test:rust   # = cargo test
```

## Manual smoke procedure (shell smoke is manual, not automated)

Because it touches the real server / real `~/.zashiki`, a human performs it.

1. Start the shell with `pnpm build && pnpm -F @zashiki/desktop dev`
2. The terminal UI appears in the window (you are not asked to enter a token =
   token injection is working)
3. Open a window from the session list and confirm that keystrokes reach the terminal
4. Close the shell's window to exit
5. In daemon (launchd) operation, after the shell exits the server stays alive under
   `launchctl list io.github.kounetsuman.zashiki`, and `curl -s http://127.0.0.1:8790/healthz`
   stays 200 (claude does not die)
6. Start the server by hand first
   (`cargo run --manifest-path crates/zashiki-server/Cargo.toml`) → start the shell →
   exit the shell → `curl -s http://127.0.0.1:8790/healthz` stays 200
   (when riding on it, the server must not be killed)
7. **Self-contained distributed .app smoke**: build with
   `pnpm -F @zashiki/desktop build:app` and copy
   `target/release/bundle/macos/Zashiki.app` to `/Applications`.
   Launch it from outside the development tree (e.g., `cd /` and then
   `open /Applications/Zashiki.app`); the sidecar spawns the bundled `zashiki-server`
   → the terminal UI appears in the window (confirming that static serving of the
   bundled client dist works). The bundled artifact placement can be verified via
   `Contents/MacOS/zashiki-server` and `Contents/Resources/client-dist/index.html`.

## Uninstall

Run from the repository root (the script itself is `scripts/uninstall.sh`):

```sh
pnpm uninstall:app                            # dry run (default; deletes nothing)
pnpm uninstall:app -- --yes                   # deletes the app, build artifacts, and items under ~/Library
pnpm uninstall:app -- --yes --purge-user-data # the above + also deletes ~/.zashiki
```

- **The default is a dry run.** It only displays the deletion targets
  (`/Applications/Zashiki.app`, `target/release/bundle/`, `dist/Zashiki.app`, and
  `io.github.kounetsuman.zashiki`-related items under `~/Library`) and deletes nothing.
  Actual deletion requires `--yes`.
- **User data `~/.zashiki/` (`repos.conf` / `saves/` / `token`) is deleted only when
  `--purge-user-data` is given** (protected by default).
- The launchd daemon (LaunchAgent `io.github.kounetsuman.zashiki`) is unloaded and its plist
  deleted when `--yes` is given.

## Known limitations

- **Riding on an existing server that does not serve client dist**: the distributed
  .app opens `http://127.0.0.1:8790` (the server's `/`). If another server is already
  running on 8790, it rides on it, but if that server was not started with
  `ZK_CLIENT_DIST` (e.g., `tauri dev` / `cargo run` without dist), it cannot serve
  `/`. In this case it shows **an error page with remediation instead of a blank
  screen** (`start()` probes whether `/` can be served, and if not, returns a message
  to "quit the dev server and relaunch"). Remediation: quit the dev server occupying
  8790 and relaunch Zashiki.app. When distributed .app instances launch against each
  other, or launch from a not-running state, the problem does not occur because the
  server they spawn is given the client dist.
- **`build:shell` alone cannot be distributed**: because it does not stage the
  bundled artifacts, it falls back to the in-repo cargo output
  (`crates/zashiki-server/target/{release,debug}/zashiki-server`) and
  `packages/client/dist` (assuming a development machine). To make it self-contained,
  use `build:app`.
- **If you kill -9 the shell**, an already-spawned server is left behind as an orphan
  (graceful shutdown happens only on normal exit / SIGTERM/SIGINT). On the next shell
  startup it is detected via healthz and ridden on, so there is no double start. To
  take it down by hand, use `pkill -f 'server/dist/index.js'`.
- **`tauri dev` defaults to `ZK_PORT=8790`**: `beforeDevCommand` derives the client
  URL from the port (`VITE_ZK_SERVER=http://127.0.0.1:${ZK_PORT:-8790}`), so setting
  `ZK_PORT` moves both the server and the client together (this is how `dev:sandbox`
  runs on 8791 alongside a production app on 8790).
- The definition of green in an environment where the GUI does not launch goes up to
  `cargo check` / `cargo test` / `tauri build --debug` (actual GUI confirmation is the
  manual smoke above).
