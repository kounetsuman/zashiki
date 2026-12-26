# VIEWER

View files opened with `Cmd+P` / `Cmd+O` or dropped in from Finder anywhere but on the terminal (view-only; leave editing to claude code). They open as tabs at the top of the main area.

- Shown with line numbers and syntax highlighting inferred from the file extension (the dark one-dark theme).
- Markdown (`.md` / `.markdown` / `.mdx`) can be toggled between code and preview within a single pane (raw HTML is escaped when rendered).
:clip:viewer-markdown-preview:
- `Cmd+F` finds text in both the code view and the Markdown preview. In the preview, Enter / Shift+Enter move between matches and Escape closes the find bar.
:clip:viewer-find:
- Clicking a link to another file of the repo in a Markdown preview (`[name](path.md)` or `[[name]]`) opens that file in the Viewer. Web links open in the default browser. A link shown greyed out with a dashed underline has no file to open, for example because it points outside the repo.
- Images from outside the repo (such as `https://` URLs) are not fetched when a Markdown preview opens; each one shows as a button with its alt text and host, and clicking it loads that image.
:clip:viewer-remote-image:
- A Mermaid diagram that would load something from outside the repo (such as an image node with an `https://` URL) is not drawn when the preview opens; it shows as a button naming the hosts, and clicking it draws that diagram.
- CSV / TSV (`.csv` / `.tsv` / `.tab`) open as a table: one colour per column, numbers aligned right, and the first record read as the header row. Clicking a header sorts the rows (ascending, descending, then back to the file's own order), and the toolbar toggles back to the raw text.
:clip:viewer-csv-sort:
- JSON Lines (`.jsonl` / `.ndjson`) open as the same table: one row per line, one column per top-level key in the order the keys first appear. Nested objects and arrays show as compact JSON, and `null` or a missing key as a blank cell. A line that is not a JSON object (broken JSON, an array, a bare value) keeps its raw text in a last, unnamed column.
- Images, videos, audio, and PDFs (`.pdf`) are shown rendered rather than as text, both when opened from a repo and when dropped from Finder. Audio covers `.mp3` / `.m4a` / `.aac` / `.wav` / `.aiff` / `.flac` / `.ogg` / `.opus`; a format the app cannot play shows "This audio format cannot be played". **Text** in the toolbar shows the file's contents as text instead (subject to the size limits below).
- Fonts (`.ttf` / `.otf` / `.woff` / `.woff2`) show the alphabet, digits, symbols, and Japanese kana and kanji drawn in that font, plus a sample sentence in Latin letters and Japanese at several sizes. Characters the font does not contain are drawn in a system font. A font the app cannot load shows "This font cannot be loaded".
- Other binary files (`.avi`, `.mkv`, …) show "This file cannot be previewed". **Text** in the toolbar shows their contents as text.
- Large files: a repo file over 20 MB shows its size and an **Open anyway** button instead of its contents, and a file over 200 MB does not open (nor does a dropped or picked file over it). Both sizes can be changed under **Viewer** on the General tab of Settings. If a file opened anyway cannot be read in time, the Viewer says it is too large to open.
- The encoding picker in the header (UTF-8 / Shift_JIS / EUC-JP) re-reads a file that is not UTF-8 (such as a Shift_JIS CSV). The chosen encoding stays with the tab until you close it (repo files only).
:clip:viewer-encoding:
- The wrap icon in the header (shown while the code view is open) wraps long lines so they fit the pane; click it again to scroll sideways instead. The choice is kept for every file you open.
- The `⧉` at the left end of the header copies that file's absolute path ("Copied the path" flashes briefly).
:clip:viewer-wrap-copy-path:
- External changes, such as those made by claude code, are reflected live automatically via polling at a fixed interval (no manual refresh needed).
- You can't edit or save files. IDE features such as completion, go-to-definition, and the minimap are also out of scope.
