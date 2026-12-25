**English** | [日本語](./README.ja.md)

# hooks/ — Claude Code hook confluence point

`notify-event.sh` is a thin shell called from Claude Code hooks (SessionStart / UserPromptSubmit / PostToolUse / PostToolUseFailure / Notification / PermissionRequest / Stop / SubagentStop) that forwards events to the zashiki server's `POST /api/hooks/event`. On receiving them, the server immediately re-evaluates state and delivers notifications.

A `PermissionRequest` is forwarded as `permission`, carrying the `tool_name` and a few fields of the call's input that the session info pane shows (`command`, `file_path`, `notebook_path`, `url`, `query`, `pattern`, `skill`, and the first question), each cut to 500 characters. Nothing else of the input is sent, such as a file's contents. The script prints nothing, so Claude Code goes on to its usual approval dialog. `PostToolUse` and `PostToolUseFailure` are forwarded as `tool` with the same fields. The server shows the call until a run with the same tool and input ends, or until the session's next prompt or turn end. An input dialog that is not a permission prompt (`elicitation_dialog`) also clears it.

A `SubagentStop` is forwarded as `subagent_end`, carrying the `agent_id` of the agent that finished alongside the parent session's id. It notifies nothing on its own: it lets the server tell an agent tray still drawn on screen after its agents are done from one whose agents are still working. A payload without `agent_id` (older Claude Code) is not counted, and such a tray keeps reading as busy.

A `Notification` is forwarded as `waiting` only when its `notification_type` puts a wizard / input dialog on screen (`permission_prompt`, `elicitation_dialog`); other types (`idle_prompt`, `auth_success`, elicitation completions) are dropped so an idle-but-finished session isn't marked waiting. A payload without `notification_type` (older Claude Code) is forwarded as before.

When `jq` is available, each event also carries `cockpit_terminal_id` — the `ZK_COCKPIT_TERMINAL_ID` zashiki sets on the claude it launches, which Claude Code passes on to its hooks — and `hook_parent_pid`, from which the server finds the claude that fired the hook. Together they let a terminal follow its claude after an in-session `/resume` or `/clear`, which moves claude to a new session id, without being misled by another claude started inside it (such as `claude -p`). A claude zashiki did not launch sends neither field. A `SessionStart` (forwarded as `session_start`) fires as soon as `/resume` or `/clear` completes, so the terminal follows the new session before the next prompt; it notifies nothing on its own.

`statusline.sh` is the companion for Claude Code's `statusLine`: it forwards the payload to `POST /api/hooks/statusline` so the session status footer can show account usage limits and the model. Both reach the statusLine command only: `rate_limits` never appears in the transcript, and the model appears there no earlier than the session's first reply. It is optional — the footer's tokens and elapsed time work without it; the usage-limit segments need it, and without it the model cell stays a dash until the first reply.

## Design guarantees

- **Never block or fail Claude Code even while the server is down** (`curl --max-time 1 … || true`, always exit 0).
- Reads the token from `~/.zashiki/token` (generated with 0600 when the server starts). If absent, the POST is silently skipped.
- **Confluence, not replacement**: if you point `ZK_LEGACY_NOTIFY` at an existing cw-side script, it is called with stdin passed through as-is after the POST (so the existing notification path is not killed).

## Setup

The app can register these for you: on first run zashiki offers a one-click setup wizard, and SETTINGS
has a "Claude Code integration" toggle. Both do an idempotent, reversible merge into
`~/.claude/settings.json` that preserves your existing hooks/statusLine (a foreign statusLine is wrapped
via `ZK_LEGACY_STATUSLINE`). When a newer build registers an event that the same install's existing registration lacks,
the server adds it at startup; an integration you turned off stays off. The manual registration below is for standalone/advanced use.

Register it in `~/.claude/settings.json` (adjust the path to your own repository location):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh session_start" }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh prompt" }] }
    ],
    "PostToolUse": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh tool" }] }
    ],
    "PostToolUseFailure": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh tool" }] }
    ],
    "Notification": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh waiting" }] }
    ],
    "PermissionRequest": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh permission" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh done" }] }
    ],
    "SubagentStop": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh subagent_end" }] }
    ]
  }
}
```

You may also pass a Claude Code hook name (`UserPromptSubmit`, etc.) directly as the argument.

### Combining with an existing notification script (confluence)

To keep an existing notification script (notify-waiting.sh / stop-notify.sh, etc.) while also routing to zashiki, specify the confluence target via an environment variable in the hook command:

```json
{
  "hooks": {
    "Notification": [
      { "hooks": [{ "type": "command", "command": "ZK_LEGACY_NOTIFY=/path/to/legacy/notify-waiting.sh /path/to/zashiki/hooks/notify-event.sh waiting" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "ZK_LEGACY_NOTIFY=/path/to/legacy/stop-notify.sh /path/to/zashiki/hooks/notify-event.sh done" }] }
    ]
  }
}
```

To avoid duplicate notifications, consolidate onto one side using `ZK_NOTIFY` (server side) and the browser notification toggle (client side).

## Session status footer (statusLine bridge)

Register `statusline.sh` as Claude Code's statusLine command so the footer can show 5-hour and weekly usage, plus the model of a session that has not replied yet:

```json
{
  "statusLine": { "type": "command", "command": "/path/to/zashiki/hooks/statusline.sh", "refreshInterval": 10 }
}
```

`refreshInterval` re-runs the statusLine on a timer on top of Claude Code's event-driven renders, so usage keeps refreshing while a session idles at a reached limit. The app's own setup wizard registers it for you.

To keep an existing statusLine as well, point `ZK_LEGACY_STATUSLINE` at it — after the POST, it is run with stdin passed through and its stdout becomes the rendered status line (confluence, not replacement):

```json
{
  "statusLine": { "type": "command", "command": "ZK_LEGACY_STATUSLINE=/path/to/legacy/statusline.sh /path/to/zashiki/hooks/statusline.sh", "refreshInterval": 10 }
}
```

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `ZK_PORT` | `8790` | Port of the server to POST to |
| `ZK_TOKEN_FILE` | `~/.zashiki/token` | Token file (override hook for testing) |
| `ZK_LEGACY_NOTIFY` | (empty) | Existing notification script to merge into (executable files only) |
| `ZK_COCKPIT_TERMINAL_ID` | (set by zashiki) | The Cockpit Terminal the claude runs in; forwarded as `cockpit_terminal_id` |
| `ZK_LEGACY_STATUSLINE` | (empty) | Existing statusLine to merge into; run via `sh -c` (a bare path or an argumented command both work) and its stdout is rendered |
