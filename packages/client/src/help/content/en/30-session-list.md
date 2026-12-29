# SESSION LIST

Sessions are shown collapsed by org (groups derived from `repos.conf`). Click the `▼` / `▶` in a heading to expand or collapse it; `(count)` is the number of sessions in that org. You can set the color of an org heading in `repos.conf` (see "repos.conf and org colors").

Double-click a row, or move focus with `↑` / `↓` and press `Enter`, to switch to that terminal (a single click only places the focus outline, to avoid accidentally triggering a heavy session). The active window is shown with a faint highlight across the whole row, and the selected one with a slightly stronger highlight.
:clip:session-list-open:

The trash button at the right end of a row appears only on the row under the pointer, the focused row, and the selected row. The first click turns it into a red "Delete" and tints the whole row red; a second click closes that session. Clicking anywhere else or pressing `Esc` cancels.
:clip:session-list-delete:

## Starting with claude options

Right-click an org heading and choose **New session with options**, or right-click a row and choose **Restart with options**. The menu turns into a one-line field after `claude`; type the options, then press `Enter` (`Esc` closes it). Leave it empty to start or restart without any.
:clip:new-session-with-options:

- The options apply to that one launch. A later restart or resume, including the one after switching accounts, starts without them.
- **Restart with options** ends the Claude run in that terminal, even one that is working, and resumes its conversation with the options. It needs a conversation to resume, so it is greyed out on a terminal where claude has not started.
- Put a value with spaces in quotes: `--append-system-prompt "be brief"`.
- Options Zashiki passes itself (`--resume`, `--continue`, `--session-id`, `--settings`, and the like) and ones that cannot run in a Zashiki terminal (`-p`, `--worktree`, `--tmux`, and the like) are refused with a message under the field. Other options are not checked: if claude rejects one, it says so in the terminal.

## Launch presets

A preset is a set of options saved under a name. The saved presets are listed under the field, each name followed by its options; click one to put its options in the field, then edit them or press `Enter` to launch.

- To save what is in the field, click **Save as preset** under it, type a name, and press `Enter` or **Save**. Saving does not launch.
- To add, rename, change, or delete presets, open **Settings** → **Claude Code** → **Launch presets**, then press **Save** in the bar at the bottom.
- Presets are shared by every org, and are kept in `~/.zashiki/config.json`.
- A preset without a name or options, or with options the field would refuse, is not saved; the reason shows under it.

## Status icons

The leading icon on each row is its current state.

| Icon | Name | When it appears |
| :-: | --- | --- |
| :icon:waiting_input: | Waiting for you | Claude is waiting for your input or confirmation. |
| :icon:running: | Running | Claude is working. The ring spins. It also shows while the session starts up. |
| :icon:idle: | Done | The reply has finished and Claude is waiting for the next instruction. |
| :icon:watching: | Watching | The reply has finished, but the task list still has unfinished tasks, or a `/loop` is waiting for its next run. |
| :icon:starting: | Starting | The terminal has just opened and Claude has not been found yet. |
| :icon:fresh: | New | Just created; the conversation has no title yet. |
| :icon:no_claude: | No Claude | A plain terminal such as zsh, with no Claude running. |
| :icon:exited: | Exited | The terminal's process has ended. Nothing can be typed into it. |
| :icon:unknown: | Unknown | The state is not being read, for example during copy-mode. |
| :icon:menu: | Menu | A Claude Code menu such as `/usage` or `/status` is open. |
| :icon:api_error: | API error | The last reply ended on an API error. |

## Marks beside the icon

Next to the status icon, a mark and a count show what else is running at the same time.

| Icon | Name | When it appears |
| :-: | --- | --- |
| :icon:limited: | Usage limit | Sits on the top-right corner of the status icon. The usage limit has been reached. |
| :icon:agent: | Subagents | The number of subagents running. |
| :icon:shell: | Shells | The number of shells running in the background. |
| :icon:shell_stalled: | Stalled shell | The shell mark turns yellow when a shell looks stalled. |
| :icon:monitor: | Monitor | The number of Monitors running. |
| :icon:mcp: | MCP task | The number of MCP tool calls Claude Code moved to the background because they ran long. |
| :icon:vitest: | vitest | The number of vitest runs. |

Each row shows the status icon and a summary title of the conversation. The org name isn't repeated on the row, since it's clear from the collapsible heading.
