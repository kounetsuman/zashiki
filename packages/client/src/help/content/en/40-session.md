# SESSION

The main area shows the terminal (Claude's output) and conversation header for the selected session. Choose which session to show from the **SESSION LIST** (this view has no open/close button of its own).

## Working in the terminal

- Dragging to select text without a modifier key copies it automatically. Right-click selects a word and copies it.
- `Cmd+C` on a selection opens **Edit clipboard**, a scratchpad for the copied text. When Claude Code wrapped a long line (a command, a URL, a path) at the terminal width, **Join wrapped lines** puts it back on one line; check the result and re-copy it. Press it again to undo.
- `Alt+drag` is passed through to the application's mouse operations (e.g. selection inside a TUI).
- Scrolling with the wheel moves through the terminal's own scrollback (kept large enough to reach the first prompt). If the session started before what the terminal holds, **Show the earlier conversation** appears at the top.
- `Shift+Enter` sends a newline (a plain Enter is sent to Claude).

## Pasting photos that just arrived

- When a new image (HEIC, JPEG, PNG, GIF, or WebP) arrives in the watched folder, a bar appears between the terminal and the footer. The folder is `~/Downloads` unless **Settings → Photo shelf** names another; folders inside it are not watched.
- The bar shows the 10 images that arrived last, latest first, ordered by when they arrived on the Mac rather than when they were taken (AirDrop keeps the time a photo was taken). The ones that arrived since you last pressed **Paste** or **Ignore** start selected and numbered in paste order. Click a thumbnail to select or deselect it; a newly selected one is pasted last.
- **Paste** (or `Cmd+Shift+V` while the bar is shown) puts the selected images into the prompt in that order, so Claude Code shows `[Image #1] [Image #2] …`. A HEIC photo is converted to a JPEG copy in a temporary folder first; the original stays where it is. Nothing is sent: press Enter yourself.
- **Ignore** hides the bar. It comes back when another image arrives. The bar appears only in the main window, not in a popped-out one.
- To paste images that were already there, press `Cmd+Shift+V` while the bar is hidden. It opens with the same 10 images and none selected; click them in the order to paste, then press **Paste** or `Cmd+Shift+V`. When the folder has no images, nothing opens.

## Dropping files on the terminal

- Drop files from Finder on the terminal to put all of them into the prompt in the order you dragged them, the way other terminals type a dropped file's path. Claude Code shows an image as `[Image #1]`. A HEIC photo is converted to a JPEG copy in a temporary folder first; any other file (a PDF, for example) is put in by its own path. Folders and packages (such as an `.app`) are left out, with a notice saying how many. Nothing is sent: press Enter yourself.
- This works in the desktop app, for the terminal shown in the main window. Files dropped anywhere else open in the Viewer, as do items that have no file of their own on the Mac yet (a photo dragged from Photos or a Mail attachment, for example).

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
