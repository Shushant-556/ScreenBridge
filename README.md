# CustomScreen

A self-hosted Chrome Manifest V3 tab-sharing MVP with a browser-only viewer, WebRTC video, two-way regular-arrow cursor overlays, and optional host-approved remote clicks/scrolling.

> This is an MVP starter project, not a security-audited or production-certified remote-support product. Test only with people and pages you trust. Remote interaction uses Chrome's powerful `debugger` permission and is disabled until the host approves a request.

## Requirements
- Windows 10/11
- Node.js 20+ (Node 24 should work)
- Google Chrome

## 1. Start the signalling/viewer server
1. Open a terminal in this folder.
2. Run `start-server.bat`.
3. Open `http://localhost:3000` to confirm the viewer server is running.

The server uses WebSocket signalling and serves the viewer application. It does not store video.

## 2. Load the Chrome extension
1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked**.
4. Select the `extension` folder inside this project.
5. Pin CustomScreen to the toolbar.

## 3. Share a tab
1. Keep the Node server running.
2. Open the website you want to share.
3. Click CustomScreen and choose **Start sharing**.
4. Copy the generated viewer URL and send it to the viewer.
5. The viewer opens the link in Chrome. No extension is needed on the viewer's computer.

For two computers on the same Wi-Fi, replace `localhost` in the viewer URL with the host computer's LAN IP address, and make sure Windows Firewall allows Node.js on a private network. The extension's server URL can be changed in its Settings. Both computers must be able to reach that server.

## Troubleshooting: no viewer link appears
- Reopen the CustomScreen popup after clicking **Start sharing**. It now keeps the startup state and displays errors reported by the capture page.
- If it reports that it cannot connect, confirm `http://localhost:3000/health` opens and returns `ok: true`.
- Open the extension's **Settings** and confirm the signalling server URL is `http://localhost:3000` when the server runs on the same computer.
- If the popup reports a tab-capture error, refresh the website tab, then click **Start sharing** again. Some protected or browser-internal pages cannot be captured.
- If you changed or reloaded the unpacked extension, refresh the website tab before starting a new session.

## 4. Remote interaction
The viewer can request control. The host sees an in-page prompt and must approve it. Approval attaches Chrome's debugger to the shared tab. The viewer can then send clicks and scroll input. The host can revoke control at any time from the in-page control banner or end the session.

This MVP intentionally does not implement remote keyboard input, file transfer, audio, recording, multiple viewers, or a TURN server. Remote click/scroll behavior can vary on protected pages and browser-internal pages.

## 5. Network / internet deployment
Localhost is for local development. For internet use, deploy the Node server behind HTTPS/WSS and configure a TURN server (for example, coturn) in `viewer/app.js` and `extension/capture/offscreen.js`. WebRTC direct connections may fail across some NATs/firewalls without TURN. Do not expose an unauthenticated signalling server publicly. Add authentication, rate limits, room expiry, origin restrictions, and operational monitoring before public deployment.

## 6. Known limitations
- Cursor overlays are browser-rendered arrow assets designed to look like a standard arrow; browsers cannot transplant another computer's true OS cursor into the remote machine. Exact pixel appearance varies by OS/theme/display scale.
- The viewer's cursor is an overlay on the host page and may be visible in the captured tab video. This MVP hides its own viewer overlay in the viewer's display layer, but exact echo suppression is not guaranteed in every browser/compositor.
- Cross-origin frames, browser internal pages, protected video surfaces, fullscreen transitions, zoom changes, and pages with unusual stacking contexts may affect overlays or remote input.
- One viewer per room is supported.
- The default STUN server is Google's public STUN service. There is no bundled TURN relay.
- The server binds to `0.0.0.0` for LAN testing. Restrict firewall access to trusted networks.

## Project layout
- `extension/` Chrome MV3 host extension
- `viewer/` browser-only viewer app
- `server/` Node.js HTTP + WebSocket signalling server
- `start-server.bat` Windows launcher

## Development
```bash
cd server
npm install
npm start
```

No Docker or database is required for the MVP. Room state is in memory and disappears when the server restarts.
