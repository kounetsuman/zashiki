# SESSION

The main area shows the terminal (Claude's output) and conversation header for the selected session. Choose which session to show from the **SESSION LIST** (this view has no open/close button of its own).

## Working in the terminal

- Dragging to select text without a modifier key copies it automatically. Right-click selects a word and copies it.
:clip:session-drag-copy:
- `Cmd+C` on a selection opens **Edit clipboard**, a scratchpad for the copied text. When Claude Code wrapped a long line (a command, a URL, a path) at the terminal width, **Join wrapped lines** puts it back on one line; inside a table cell, it keeps only the text of the cell the selection starts in. Check the result and re-copy it. Press it again to undo.
:clip:session-join-wrapped:
- `Cmd+click` on inline code (text Claude Code shows in a color of its own, such as a path or a command) copies the whole of it, even when it was wrapped onto several rows or inside a table cell. Hold `Cmd` while you point at it to see it underlined.
:clip:click-copy-table-cell:
- `Cmd+click` on a link opens it in the browser; `Cmd+Shift+click` copies where it points instead.
:clip:click-copy-link:
- `Alt+drag` is passed through to the application's mouse operations (e.g. selection inside a TUI).
- Scrolling with the wheel moves through the terminal's own scrollback (kept large enough to reach the first prompt). If the session started before what the terminal holds, **Show the earlier conversation** appears at the top. Text in it can be selected and copied with `Cmd+C` or the right-click menu.
- `Shift+Enter` sends a newline (a plain Enter is sent to Claude).

## Pasting photos that just arrived

- When a new image (HEIC, JPEG, PNG, GIF, or WebP) arrives in the watched folder, a bar appears between the terminal and the footer. The folder is `~/Downloads` unless **Settings → Photo shelf** names another; folders inside it are not watched.
- The bar shows the 10 images that arrived last, latest first, ordered by when they arrived on the Mac rather than when they were taken (AirDrop keeps the time a photo was taken). The ones that arrived since you last pressed **Paste** or **Ignore** start selected and numbered in paste order. Click a thumbnail to select or deselect it; a newly selected one is pasted last.
- **Paste** (or `Cmd+Shift+V` while the bar is shown) puts the selected images into the prompt in that order, so Claude Code shows `[Image #1] [Image #2] …`. A HEIC photo is converted to a JPEG copy in a temporary folder first; the original stays where it is. Nothing is sent: press Enter yourself.
:clip:session-paste-photos:
- **Ignore** hides the bar. It comes back when another image arrives. The bar appears only in the main window, not in a popped-out one.
- To paste images that were already there, press `Cmd+Shift+V` while the bar is hidden. It opens with the same 10 images and none selected; click them in the order to paste, then press **Paste** or `Cmd+Shift+V`. When the folder has no images, nothing opens.
:clip:session-recent-photos:

## Dropping files on the terminal

- Drop files from Finder on the terminal to put all of them into the prompt in the order you dragged them, the way other terminals type a dropped file's path. Claude Code shows an image as `[Image #1]`. A HEIC photo is converted to a JPEG copy in a temporary folder first; any other file (a PDF, for example) is put in by its own path. Folders and packages (such as an `.app`) are left out, with a notice saying how many. Nothing is sent: press Enter yourself.
:clip:session-drop-files:
- This works in the desktop app, for the terminal shown in the main window. Files dropped anywhere else open in the Viewer, as do items that have no file of their own on the Mac yet (a photo dragged from Photos or a Mail attachment, for example).

## Session footer

- The footer under the terminal shows the model, tokens, and elapsed time of the session.

## Session info

- While a session is selected, a toolbar shows under the SESSION LIST with the **links**, **images**, **pasted texts**, **commits**, **stats** and **timeline** icons.
- The links, images, pasted texts and commits icons show a count at their bottom right (none at zero). While a commit is not pushed yet, the commits count stands out in the attention color.
- Under the toolbar, a pane three lines tall shows what the selected session is doing that its row cannot, most urgent first:
  - What the session is waiting for you on: the tool it asks to run with the command or file, or the question it asks (attention color).
  - A subagent that has not finished and has written nothing for two minutes, by its description, with how long it has been quiet (attention color).
  - A background shell that looks stuck, with why: no output for a while, the same last line over and over, or running for a long time (attention color).
  - While subagents are running, how many of the subagents started since your last message are done, with a progress bar.
  - The other background shells, with how long they have run.
- Past three lines, the third line counts the rest. The pane keeps its height when it is empty, so the list above it does not move.
- Clicking an icon opens the **Session info** dialog with that icon's tab selected. The tabs at its top move between the lists without closing it. `Escape`, the close button, or a click outside the dialog closes it and returns focus to the terminal.
:clip:session-info-toolbar:
- **Links**: the URLs that came up in the conversation, by tab.
- **Images**: the session's images as thumbnails. **Pasted** holds the images you pasted (captioned `#N` and the time); **Seen by AI** holds the images that came back to Claude from a tool, such as a file it read or a screenshot it took (captioned with the file or tool name). Click a thumbnail to open the image full size in the Viewer.
- **Pasted texts**: the texts you pasted into the session, newest first. Each one shows `#N`, its line count, the time, and its first two lines. Hover over a text (or move focus to it) to copy the whole text or open it in the Viewer.
- **Commits**: the commits Claude made in the session. The branch of the latest commit shows at the top, and **Not pushed** comes before **Pushed**, newest first in each. Each commit shows its subject, short hash, time, and the lines it added and removed. A merge commit is labeled **merge**, and its lines and changes are what it brought into the branch it was merged into. Click a commit to open its changes in the Viewer; hover over it (or move focus to it) to copy its hash. When Claude created a pull request in the session, it is linked at the bottom and opens in the browser.
- **Stats**: what Claude did in the session, counted in four groups: files, commands, external access and denials. Click a row to move to the **Timeline** narrowed to it. **All links** under external access moves to the **Links** tab.
:clip:session-stats-timeline:
- **Timeline**: the same activity in time order, along with what Claude thought on the way, as **Thinking** rows in dimmed text. Click a Thinking row to show its whole text, and click it again to fold it back to one line. The buttons at its top narrow it by kind; **Thinking** shows only the Thinking rows. A thought saved in the transcript without its text is left out. A **Subagent** row with a chevron (›) opens on click to show what that subagent did, indented under the row, from the time it was started. While it is open, the chevron points down and the steps keep updating, and a Subagent row among them opens the same way. The buttons at the top narrow only the session's own rows, so an open subagent's steps are always shown whole. A Subagent row without the chevron cannot be opened, as its steps could not be found.
- When the same command failed three or more times in a row, a line in the attention color under the buttons at the top of the **Timeline** says how many times. Other steps between the failures do not matter, but the command succeeding, being denied or being interrupted starts the count over; one still running is left out of the count. Up to three such lines show, newest first. **Go to row** shows every row again and scrolls to the first of those failures. Only the session's own commands are counted, not the steps of a subagent.

## Searching the Timelines

- `Cmd+K` opens a search window over the **Timelines** of the open sessions. Type two or more characters to find the rows that contain them, ignoring case: prompts, commands, file paths, thoughts, subagent descriptions and the rest. A row that shows only its first line is found by its whole text too. Only each session's current conversation is searched, not the steps inside a subagent.
- The hits are grouped by session, the session whose conversation started last first, and the newest hit comes first in each. Each hit shows its time, its kind and its text with the matched part in bold. Up to 200 hits show. When nothing matches, **No matches** shows.
- Up and down arrows move the selection. Enter, or a click, opens the **Session info** dialog of that session on the **Timeline**, showing every row and scrolled to the hit. `Escape` closes the window.

## Renaming a session

- Double-click a session's tab to rename it in place. `Enter` confirms, `Escape` cancels, and clicking away confirms it (an Enter that confirms a conversion does not confirm the edit). The SESSION LIST shows the new name too.
:clip:session-rename-tab:
- A manually set title takes top priority; failing that, the auto-summary; failing that, the window name is shown.
- The action to close (kill) a session isn't placed here—it's consolidated in the **SESSION LIST**. You can create a new session with `Cmd+N`.
