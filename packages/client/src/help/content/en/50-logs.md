# LOGS

When something is slow or goes wrong, what is needed to find out why is in the log files, in `~/Library/Logs/zashiki/`. They stay on this Mac.

- `server.log`: errors, and starts and stops.
- `operations.log`: how long things took, such as opening a terminal.
- `input.log`: text typed into terminals and where keyboard focus went, only while recording is on.

`server.log` and `operations.log` are written by default. Each can be switched off under **Development mode** in Settings; the file is kept, and switching it on again resumes writing.

Two settings are under **Development mode** in Settings (`Ctrl+Alt+S`).

- **Record typed input**: switch it on when typed text sometimes arrives wrong (extra or missing characters) or typing sometimes does nothing until you click, use zashiki as usual until it happens again, then switch it off. Everything typed into a terminal is kept, and so are keys pressed while no text field has focus, which can include passwords.
- **Maximum log file size**: the size one file can reach before a new one is started, from 1 to 100 MB (10 MB by default). Three older files are kept of each log, compressed. A larger size keeps older records and uses more disk space.
