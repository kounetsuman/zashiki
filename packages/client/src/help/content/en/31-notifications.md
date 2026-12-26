# NOTIFICATION

Use the 🔔 (notification) icon at the far right of the footer to check messages from zashiki. A count badge appears on the icon when there are unread items.

- Clicking the icon opens the **NOTIFICATION view**, which lists notifications newest first. Opening the view marks unread items as read.
- New notifications also appear briefly as a **toast** at the bottom right of the screen. They remain in the list after the toast disappears.
- Claude Code events such as awaiting response or done appear at the top right as **toasts you can click to jump to that terminal**. Choose how many show at once (3–10, default 3) with "Shown at once" on the **Notifications** tab of Settings. The same tab switches notifications and sound on or off per event, and choosing a sound type plays it once. Any extras appear as the visible ones clear. Each terminal has one toast showing its latest event, but sub-agent and background shell events don't replace an awaiting response or done toast.
:clip:toast-jump:
- A notification's color shows its status: **blue** for news such as something finishing or starting, **yellow** for things that need you, such as awaiting a response or a restart, and **red** for things that could not be done, such as a file that cannot be previewed or saved. A toast's border takes this color, and the title in a toast or in the list starts with an icon for the event (done, awaiting response, sub-agent, background shell, notice, warning, error) in the same color.
- Dismissible notifications can be removed with the ✕ in the list. Non-dismissible ones (such as the restart-required notice below) disappear automatically once their cause is resolved.

## Current notifications

- **Configuration file restart required**: When you change the org (organization) makeup in `repos.conf`, a "please restart" notification stays visible (it doesn't disappear until you restart). Color changes take effect immediately, so this notification isn't shown for them. See "repos.conf and org colors" for details.

In the future, update announcements and release notes are also planned to appear here.
