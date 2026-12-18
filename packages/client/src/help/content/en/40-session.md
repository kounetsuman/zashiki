# SESSION

The main area shows the terminal (Claude's output) and conversation header for the selected session. Choose which session to show from the **SESSION LIST** (this view has no open/close button of its own).

## Working in the terminal

- Dragging to select text without a modifier key copies it automatically. Right-click selects a word and copies it.
- `Cmd+C` on a selection opens **Edit clipboard**, a scratchpad for the copied text. When Claude Code wrapped a long line (a command, a URL, a path) at the terminal width, **Join wrapped lines** puts it back on one line; check the result and re-copy it. Press it again to undo.
- `Alt+drag` is passed through to the application's mouse operations (e.g. selection inside a TUI).
- Scrolling with the wheel moves through the terminal's own scrollback (kept large enough to reach the first prompt). If the session started before what the terminal holds, **Show the earlier conversation** appears at the top.
- `Shift+Enter` sends a newline (a plain Enter is sent to Claude).

## Session footer

- The footer under the terminal shows the model, tokens, and elapsed time of the session.
- The **link** button lists the URLs that came up in the conversation, by tab.
- The **image** button lists the session's images as thumbnails, with the number of images on the button. **Pasted** holds the images you pasted (captioned `#N` and the time); **Seen by AI** holds the images that came back to Claude from a tool, such as a file it read or a screenshot it took (captioned with the file or tool name). Click a thumbnail to open the image full size in the Viewer.
- The **paste** button lists the texts you pasted into the session, newest first, with the number of texts on the button. Each one shows `#N`, its line count, the time, and its first two lines. Hover over a text (or move focus to it) to copy the whole text or open it in the Viewer.
- While Claude keeps a task list, the **task** button shows how many tasks are done out of all of them (such as `3/7`). Its popover shows the same count with a progress bar and lists the tasks in the order Claude made them: a done task is struck through, the task in progress is highlighted with what Claude is doing under it, and the rest wait with an empty circle. The list is read-only. The button goes away while there is no task.
- The **commit** button lists the commits Claude made in the session, with their number on the button; the number stands out in the attention color while a commit is not pushed yet. The popover shows the branch of the latest commit at the top and lists **Not pushed** before **Pushed**, newest first in each. Each commit shows its subject, short hash, time, and the lines it added and removed. A merge commit is labeled **merge**, and its lines and changes are what it brought into the branch it was merged into. Click a commit to open its changes in the Viewer; hover over it (or move focus to it) to copy its hash. When Claude created a pull request in the session, it is linked at the bottom and opens in the browser.
- Only one of these popovers is open at a time. `Escape` or the close button closes it and returns focus to the terminal.

## Conversation header

- Click the title to edit it in place. `Enter` confirms, `Escape` cancels, and clicking away confirms it (an Enter that confirms a conversion does not confirm the edit).
- A manually set title takes top priority; failing that, the auto-summary; failing that, the window name is shown.
- The action to close (kill) a session isn't placed here—it's consolidated in the **SESSION LIST**. You can create a new session with `Cmd+N`.
