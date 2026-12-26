**English** | [日本語](./README.ja.md)

# @zashiki/client

A Vite + React + xterm.js browser client. State is a thin store (zustand) that receives `state.sync`. The spec for each UI View and state transition lives in the `*.test.tsx` / `*.test.ts` next to each component as the source of truth.

## Domain model (ubiquitous language)

Canonical UI terms. Some code still uses legacy names (`windowId`, `SessionState`, `PanelId`); those renames are tracked as follow-ups. Naming rules (casing, the wire boundary) live in the root [`CLAUDE.md`](../../CLAUDE.md).

- **Area** — a layout region that holds Views.
- **View** — the concept drawn into an Area; its contents vary per View. (There is no "Panel"; sub-area surfaces are `… View`.)

```
Main Area
├ Cockpit Tabs — Memo (opt-in, pinned first) | Cockpit Terminal | Viewer | Diff
└ Cockpit View — shows a Cockpit Terminal | a Viewer (one per Cockpit Tab)
     └ Cockpit Terminal — the durable unit; a Claude Session (sid) runs inside it
          ├ CockpitTerminalState — waiting_input / running / running_bg_agent / idle / watching / no_claude / exited / starting / unknown
          ├ Background Activity — runningSubagents / shellsRunning / monitorsRunning / mcpTasksRunning / vitestRunning / limited (orthogonal flags)
          ├ menuOpen — orthogonal flag; a Claude Code menu/overlay overrides the state glyph with a gear
          ├ apiError — orthogonal flag; a turn that ended on an API error overrides an idle state glyph
          ├ History View — read-only, laid over the terminal by the button at its top: the earlier conversation of its Claude Session from the transcript, down to where the terminal takes over (`src/lib/conversation-window.test.ts`, `src/lib/conversation-seam.test.ts`)
          └ term / termId — the xterm.js render slot (attaches to a Cockpit Terminal)

Sub Area
├ Cockpit Terminal List View — grouped by Organization; a row is a Cockpit Terminal (select → shown in the Cockpit View)
│ └ Session Info Toolbar — under the list for the active Cockpit Terminal: one button per Session Info View tab, with a count badge (`src/ui/SessionInfoToolbar.test.tsx`)
│ └ Session Info Pane — under the toolbar, always three lines tall: the active Cockpit Terminal's quiet subagents, stalled background shells, subagent batch progress and running shells, the rest counted past three (`src/session/session-info-pane.test.ts`)
├ Background Task View — the Cockpit Terminals idle for a day or more, grouped at the top (`src/lib/idle-cockpit-terminals.test.ts`); below them every Cockpit Terminal's background Bash tasks, stalled ones first, with the rule that flagged them (`src/session/background-task-rows.test.ts`)
└ Notification View (unread/read) / Help View / Settings View

Navigation Area — switches Sub Area Views
Cockpit Footer — per-terminal status: model, tokens, elapsed time
Session Info View — a modal opened from the Session Info Toolbar on the tab clicked (`src/ui/SessionInfoModal.test.tsx`)
├ Links — the URLs the Claude Session has seen (`src/session/session-links.test.ts`)
├ Images — as thumbnails, the images pasted into the Claude Session and those its tools returned; one opens in the Viewer (`src/session/session-images.test.ts`)
├ Pasted Texts — the texts pasted into the Claude Session with their first lines; one can be copied or opened in the Viewer (`src/ui/SessionPastedTextsSection.test.tsx`)
├ Commits — the commits the Claude Session made, not pushed first, and the pull request it created; a commit's patch opens in the Viewer (`src/ui/SessionCommitsSection.test.tsx`)
├ Stats — what the Claude Session did, counted as files, commands, external access and denials; a row opens the Timeline narrowed to it (`src/session/session-stats.test.ts`)
└ Timeline — the same activity in time order (`src/session/session-stats.test.ts`)
Overlays — Notification Toast, Modal, Dashboard
```

- **Cockpit Terminal** (was window/session) — not called "session": Ctrl+C ends the Claude run, but the terminal itself survives.
- **Claude Session** (`sid`) — the transient Claude Code run inside a Cockpit Terminal.
- **Viewer** — read-only file viewer; zashiki is a vibe-coding-only cockpit, so there is no plan to grow it into an editor.
- **Memo** — the single opt-in scratchpad editor, pinned to the front of the Cockpit Tabs when enabled in Settings. It is the one deliberate exception to the read-only rule (Viewer/Diff stay read-only); Cmd-S saves it to `<repos.conf dir>/memo.md`, which the server broadcasts (`memo.sync`) so every client stays in sync. An unsaved edit shows a dirty dot on the tab. Tab / Shift+Tab indent and outdent every line the selection touches, on the indent unit shared with the clipboard edit modal (`src/ui/editor-indent.test.ts`).
- **Pinned tab** — any tab can be pinned from its right-click menu. Pinned tabs render in their own fixed strip at the left, so scrolling the other tabs never hides them. While other tabs are open the strip takes at most two thirds of the bar, so pinning a lot of tabs can never leave the rest unreachable; the pinned tabs narrow to fit that cap, and the strip scrolls within itself once they reach the width of their own controls. The Memo tab is pinned implicitly (front-most, no pin toggle). The canonical rules live in `src/tabs/tab-model.test.ts`.
- **Organization** (`org`) — a Cockpit Terminal belongs to one; the list is grouped by it.
- **Dashboard** — an optional page drawn over the cockpit when zashiki starts and/or when the Mac wakes from sleep; Settings holds the address, the moment, and every time vs. once a day. A blank address (the default) shows nothing. A web address is framed as it is, so a site that refuses to be framed will not appear. In the desktop app the frame stays on that address's origin: a link or redirect to another origin (a sign-in page, `example.com` → `www.example.com`, `http` → `https`) does not load, so configure the final address, and content the page embeds from other origins stays blank; a local file must be an `.html` file and has to be self-contained, because the files it links to are not served. Either way the page runs in an opaque origin, so it can never reach the app's token or storage but its own scripts cannot use cookies or storage either. Escape, the backdrop, and ✕ all dismiss it, but once the pointer has moved focus into the page itself, Escape belongs to that page — ✕ always works. The rules live in `src/lib/dashboard.test.ts` and `src/ui/useDashboard.test.tsx`.

## Running (development)

```sh
# 1. Start the Rust server (the startup log prints the token file location. The token is at ~/.zashiki/token)
cargo run --manifest-path crates/zashiki-server/Cargo.toml

# 2. Start the client dev server (a different port from the server)
VITE_ZK_SERVER=http://127.0.0.1:8790 pnpm -F @zashiki/client dev

# 3. Open it in a browser (the token is the value in ~/.zashiki/token)
open "http://127.0.0.1:5173/?token=<token>"
```

On first access the token is saved to sessionStorage and immediately stripped from the URL
(cookies are not used). Closing the tab clears the token, so
re-entry is via a URL with `?token=`.

## Manual checklist (not covered by automated tests)

Because the feel of IME composition, scrolling, and copying cannot be reproduced with Playwright,
a human verifies the following before release.

### IME Japanese input

- [ ] Japanese can be typed in the terminal (the pre-edit string before conversion is displayed on xterm.js)
- [ ] Only the string converted with Space and committed with Enter is sent to the pty (the pre-edit is not sent twice)
- [ ] The conversion candidate window appears near the cursor position (does not jump off-screen or to the origin)
- [ ] No characters are dropped when typing ASCII right after committing
- [ ] Typing Japanese at the Claude Code prompt → sending → the display does not break

#### Recording IME input for a bug report

When typed text arrives wrong only sometimes (extra or missing characters), switch on Settings →
Development mode → "Record typed input". From then on the events of the terminal's hidden input field
(keys, IME conversions, the field's contents) and what it sent go to `input.log`, one JSON object
per line, beside the other [logs](../../README.md#logs).

### Scrolling

- [ ] The wheel scrolls back through xterm.js's own scrollback and reaches the first prompt
- [ ] Scrolling to the bottom returns to the live view
- [ ] Key input (such as `q`) still reaches the terminal while scrolled up
- [ ] The UI does not freeze even during heavy output (such as `yes`) (flow control; it catches up after being stopped)

### Copy

- [ ] Shift+drag allows text selection in xterm.js (does not conflict with the application's mouse mode)
- [ ] Selecting automatically copies to the clipboard (verify by pasting into another app)
- [ ] Copying lines containing Japanese or box-drawing characters is not garbled
- [ ] Right-click brings up the browser's standard context menu

### Reconnection

- [ ] Restarting the server turns the status bar to reconnecting, and the terminal is re-displayed after recovery
- [ ] The window selected in the window switcher bar keeps being displayed even after reconnection

### Memo (editable, so not fully reproducible in Playwright)

- [ ] Typing in the Memo editor shows a dirty dot on the tab; Cmd-S saves and clears the dot
- [ ] The saved text survives a reload (and is written to `<repos.conf dir>/memo.md`)
- [ ] Editing `memo.md` externally (or from a second client) updates the editor without clobbering an in-progress unsaved edit
