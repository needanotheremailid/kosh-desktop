# Kosh Electron Desktop Shell

Minimal, offline-first Electron wrapper for Kosh's local Python stdlib + SQLite service (`server.py`), replacing the Edge `--app` profile-lock launcher.

## Security & Lifecycle Guarantees
- **Single-instance focus:** Uses `app.requestSingleInstanceLock()`. Re-launching Kosh restores and focuses the visible `BrowserWindow` (and forwards optional `--workspace`, `--note`, `--view` targets) instead of getting blocked by an invisible browser profile lockfile.
- **Zero remote network egress:** `session.defaultSession.webRequest.onBeforeRequest` allows only Kosh's verified loopback origin (`http://127.0.0.1:<port>/...`) plus same-origin `blob:` / `data:` assets.
- **Hardened renderer:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, deny-by-default `will-navigate` and `setWindowOpenHandler`, and a narrow `window.koshDesktop` preload allowlist (`chooseDialog`, `notifyQuit`, `onNavigate`, `onExternalChange`).
- **Session token boundary:** `X-App-Token` never appears in launch URLs or logs. Clean Quit reads `data/agent-session.json` privately to invoke `POST /api/shutdown`.
- **Agent live refresh:** Watches `data/` SQLite file changes so `agent.py` / `mcp_server.py` updates refresh the open Kosh window cleanly when no unsaved edits conflict.

## Running & Testing
```powershell
# Run pure Node security & server-bridge unit tests (no Electron download needed)
node --test electron/test/*.test.js

# Launch with an installed or cached Electron binary
electron electron/ --data-dir "C:\path\to\data"
```
