# FrozenRun Desktop

The Electron desktop app starts the local-only FrozenRun server and exposes the dashboard, chat, bot terminal, developer settings and world view. Main dashboard sidebar entries open in dedicated native windows; a window for a section is reused when it is already open.

Use Node.js 24:

- `npm install`
- `npm run check`
- `npm run smoke`
- `npm run desktop`

Build a Windows NSIS installer with `npm run dist:win`. See [AUTO-UPDATE.md](../AUTO-UPDATE.md) for the release and update procedure.
