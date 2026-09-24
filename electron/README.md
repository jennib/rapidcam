# rcam desktop (Electron)

The desktop app is the web app, unchanged, in an Electron shell. `dist/` is the
same build the website serves; this folder adds a window, the `.rcam` file
association and a Web Serial port picker. There is no second copy of any app
code.

| File | What it is |
|---|---|
| `main.ts` | Main process: serves `dist/` at `app://rcam/`, file association, port picker, menu, window lockdown |
| `preload.cts` | The whole bridge the page can see (`window.rcamDesktop`) — keep it small |
| `../src/io/desktopBridge.ts` | The page's side: turns an OS-opened path into a handle `ProjectManager` can Save to |
| `../electron-builder.config.mjs` | Main build: Windows + Linux (x64, arm64), macOS 13+ universal |
| `../electron-builder.legacy-mac.config.mjs` | Legacy build: macOS 12 Monterey, pinned to Electron 43 |

## Commands

```bash
npm run desktop                 # build the web app + shell, run it
npm run desktop:dist            # installers for THIS OS, into release/
npm run desktop:dist:mac-legacy # the macOS 12 build (run on a Mac)
npm run desktop:icon            # re-render build/icon.png from public/icon.svg
```

Installers are built on the OS they target: Windows installers on Windows, the
Mac `.dmg` on a Mac, Linux packages on Linux. Cross-building is unreliable, and
Mac signing only works on a Mac.

## Platforms

| | Build | Arch |
|---|---|---|
| Windows 10/11 | main | x64, arm64 — one installer each, never combined |
| macOS 13 Ventura or newer | main | universal (Intel + Apple Silicon) |
| macOS 12 Monterey | legacy (Electron 43) | universal |
| Linux | main | x64, arm64 — AppImage and .deb |

**Windows downloads:** `rcam-<version>-win-x64.exe` is THE Windows download
(Intel and AMD, which is almost everyone). `…-win-arm64.exe` is for Windows on
ARM laptops (Snapdragon / Copilot+ PCs). A download page shows one button for
x64, with a small "Windows on ARM" link below it, as VS Code and Chrome do. A
combined installer was rejected: it is ~218 MB, twice what almost every user
needs.

**Bumping Electron:** `test/desktopBuild.test.ts` holds a table of each Electron
major's macOS floor and fails on a major it doesn't know. That is deliberate. An
Electron upgrade that silently raises the floor lets macOS install a build it
then refuses to open. Look the floor up in Electron's release notes and add the row.

**The legacy Mac build** stops getting Chromium security fixes when Electron 43
leaves Electron's support window. Decide then whether to keep shipping it.

## Verified vs not

Driven for real on Windows 11 (x64), 2026-09-24:
- a `.rcam` passed on the command line (as a double-click does) opens straight
  into the drawing, with no start screen over it; Ctrl+S overwrites that same file
- Web Serial: the port picker lists the machine's real ports with their COM
  names, and `requestPort()` returns the chosen one
- the packaged app (`release/win-unpacked`) serves the schema, fonts and both
  CAM workers from inside `app.asar`

**Not verified or not done yet:**
- **macOS and Linux builds:** never run. The Mac Edit menu in particular
  (see `installMenu` in `main.ts`) needs checking on real hardware.
- **Code signing:** unsigned. Windows shows a SmartScreen warning. macOS needs
  an Apple Developer ID and notarisation, or Gatekeeper blocks the app.
- **Auto-update:** none. When it is added, the main and legacy Mac builds need
  separate update channels.
- **CI:** no workflow builds installers yet.
- **rcamhub sign-in:** the desktop origin is `app://rcam`. The hub's
  credentialed requests will fail unless the hub allows that origin.
- **Storage:** autosave, recents and settings live under the desktop origin,
  separate from the website's. Nothing migrates between the two; users bring
  work across as `.rcam` files.
- **`navigator.serial.getPorts()`** returns no ports (Chrome would return the
  ones the user picked before). The app doesn't call it today. A future
  "reconnect to the last port" feature needs `main.ts` to remember the ports
  the user chose.
