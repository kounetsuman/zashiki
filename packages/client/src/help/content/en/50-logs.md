# LOGS

When something is slow or goes wrong, what is needed to find out why is in the log files, in `~/Library/Logs/zashiki/`. They stay on this Mac.

- `server.log`: errors, and starts and stops.
- `operations.log`: how long things took, such as opening or starting a terminal and seeing typed keys appear, with how busy the Mac was at the time.
- `input.log`: text typed into terminals and where keyboard focus went, only while recording is on.

Under "Logs" on the **Developer** tab of Settings (`Ctrl+Alt+S`), each file is described with its own switch, followed by the maximum size.

- **The server.log and operations.log switches**: both are on by default. Switching one off stops new lines going to that file; the file is kept, and switching it on again resumes writing. While server.log is off, a crash of the app leaves no record of its cause either. The change applies at once.
- **The input.log switch**: switch it on when typed text sometimes arrives wrong (extra or missing characters) or typing sometimes does nothing until you click, use zashiki as usual until it happens again, then switch it off. Everything typed into a terminal is kept, and so are keys pressed while no text field has focus, which can include passwords.
- **Maximum size per file**: the size one file can reach before a new one is started, from 1 to 100 MB (10 MB by default). Three older files are kept of each log, compressed. A larger size keeps older records and uses more disk space. Press **Save** at the bottom to save it.
