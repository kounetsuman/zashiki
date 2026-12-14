# SESSION

The main area shows the terminal (Claude's output) and conversation header for the selected session. Choose which session to show from the **SESSION LIST** (this view has no open/close button of its own).

## Working in the terminal

- Dragging to select text without a modifier key copies it automatically. Right-click selects a word and copies it.
- `Cmd+C` on a selection opens **Edit clipboard**, a scratchpad for the copied text. When Claude Code wrapped a long line (a command, a URL, a path) at the terminal width, **Join wrapped lines** puts it back on one line; check the result and re-copy it. Press it again to undo.
- `Alt+drag` is passed through to the application's mouse operations (e.g. selection inside a TUI).
- Scrolling with the wheel moves through the terminal's own scrollback (kept large enough to reach the first prompt). If the session started before what the terminal holds, **Show the earlier conversation** appears at the top.
- `Shift+Enter` sends a newline (a plain Enter is sent to Claude).

## Conversation header

- Click the title to edit it in place. `Enter` confirms, `Escape` cancels, and clicking away confirms it (an Enter that confirms a conversion does not confirm the edit).
- A manually set title takes top priority; failing that, the auto-summary; failing that, the window name is shown.
- The action to close (kill) a session isn't placed here—it's consolidated in the **SESSION LIST**. You can create a new session with `Cmd+N`.
