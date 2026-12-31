# Keybindings

## Session actions

- `Cmd+N`: Create a new session in the org of the highlighted session (works even while the terminal is focused).
- `Ctrl-N`: While the session list view is focused, create a new session in the selected session's org (or the first org if none is selected).
- `Ctrl-X`: Close the selected session (with an inline confirmation).
- `Cmd+K`: Open the Timeline search to find a prompt, command, file path, thought or subagent description in the Timelines of the open sessions (see **SESSION**). Arrow keys move the selection, Enter opens, Escape closes.
- `Cmd+Shift+V`: While the photo bar is hidden, open it with the 10 images that arrived last, none selected; while it is shown, paste the selected photos into the prompt (see **SESSION**). It works for the terminal shown in the main window, and is left alone while you type in a text field or a dialog is open.

You can also use right-click. Right-click an org heading → New session, or New session with options; right-click a row → Restart with options, or Delete. The "with options" items add what you type, such as `--chrome`, to that one `claude` launch, and list your saved presets under the field (see **SESSION LIST**).
:clip:right-click-menus:

## Opening files

- `Cmd+O`: Open the native file picker and show each chosen file read-only in its own Viewer tab (Cmd+click or Shift+click to choose several).
- `Cmd+P`: Open the quick-open palette to fuzzy-find a file across all orgs (the active org ranks first) and open it. Append `:` and a line number (e.g. `App.tsx:42`) to jump to that line. Arrow keys move the selection, Enter opens, Escape closes.
:clip:quick-open-line:

## Toggling view visibility (NAVIGATION)

Use `Ctrl+Alt+<key>` to toggle each view's visibility.

- `Ctrl+Alt+A`: Activity
- `Ctrl+Alt+B`: Background Tasks
- `Ctrl+Alt+N`: Notifications

`Cmd+B` opens or closes the left area (reopening the view you last had open), and (like the other meta shortcuts) works even while the terminal is focused.

## Help and Settings

Both open as a modal dialog (Escape or the close button dismisses it).

- `Ctrl+Alt+H`: Help
- `Ctrl+Alt+S`: Settings
