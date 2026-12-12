# PHOTOS FROM AN IPHONE

Share photos from an iPhone, and zashiki puts them into a Cockpit Terminal's prompt as `[Image #1] [Image #2] …`. It is the same few taps however many photos you send. zashiki never presses Enter, so you can add a message before sending.

## What you need

- **Tailscale** signed in with the same account on the iPhone and this Mac. The photos travel only over Tailscale; zashiki does not listen anywhere else.
- The **Shortcuts** app on the iPhone.

## Setting up (once)

1. Open Settings (`Ctrl+Alt+S`) > **iPhone photos** and turn on **Receive photos from an iPhone**. If it says Tailscale isn't running, start Tailscale on this Mac; receiving starts on its own.
2. Scan the first code with the iPhone camera and add the **Send to zashiki** Shortcut.
3. In Photos, select photos and share them to **Send to zashiki**. The first time, the Shortcut asks to scan a code: scan the second code in Settings. It holds this Mac's address and a token.

## Sending

Select photos (any number), share, and choose **Send to zashiki**. A dialog opens on the Mac:

- **★ Recommended** lists up to 5 Cockpit Terminals you have used most and most recently. The first one is selected, so Enter alone pastes there.
- The other columns list each org's Cockpit Terminals. ↑↓ choose, ←→ switch column, Enter or a double-click pastes.
- The last row of each column, **+ New Cockpit Terminal**, opens a new terminal in the org picked in its dropdown and pastes once Claude Code is ready.
- Closing the dialog throws the photos away.

## Renewing the token

Anyone who scans the second code can send photos to this Mac. If someone else saw it, press **Renew the token** twice. A phone set up before can no longer send: delete `zashiki.json` from the Shortcuts folder in the iPhone's Files app, then send again and scan the new code.
