# RapidCAM desktop (Electron)

The desktop app is the web app, unchanged, in an Electron shell. `dist/` is the
same build the website serves; this folder adds a window, the `.rcam` file
association and a Web Serial port picker. There is no second copy of any app
code.

| File | What it is |
|---|---|
| `main.ts` | Main process: serves `dist/` at `app://rapidcam/`, file association, port picker, menu, window lockdown |
| `updater.ts` | Downloads, checks and starts an update (see "How it updates") |
| `preload.cts` | The whole bridge the page can see (`window.rcamDesktop`) — keep it small |
| `mcpLive.ts` | Experimental: an MCP server an AI client can drive the live window through — see below |
| `../mcp/desktop-bridge.ts` | Stdio<->HTTP proxy for `mcpLive.ts` — what Claude Desktop's config actually spawns (its logic is `../mcp/desktopBridgeServer.ts`) |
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

## Releasing

`.github/workflows/release.yml` builds every installer on GitHub's Windows, Mac
and Linux machines and attaches them to a **draft** release:

1. Bump `version` in `package.json` and commit it on `main` (the workflow
   refuses a tag that disagrees, since the file names come from that version).
2. `git tag v1.13.0 && git push origin v1.13.0`.
3. When the run finishes, launch a packaged build once: the Windows installer
   from the draft, or `npm run desktop:dist` and `release/win-unpacked/RapidCAM.exe`.
   `npm run desktop` and the unit tests run with `node_modules` present, so
   neither can see a packaged app that needs something the installer does not
   ship. 2.1.1 would have died at launch that way and was caught only because it
   was still a draft. `test/desktopShellImports.test.ts` catches the cause for the
   shell's own imports; a launch is the only check of the whole package.
4. Open the draft under **Releases**, check the files, and press **Publish**.

It runs **only** on a tag or by hand (Actions → Release → Run workflow, which
keeps the installers as run artifacts instead of making a release). Never on a
PR: it costs roughly 170 billed minutes a run, most of it macOS at 10×, and
`test/desktopBuild.test.ts` fails if a PR trigger is added.

## Platforms

| | Build | Arch |
|---|---|---|
| Windows 10/11 | main | x64, arm64 — one installer each, never combined |
| macOS 13 Ventura or newer | main | universal (Intel + Apple Silicon) |
| macOS 12 Monterey | legacy (Electron 43) | universal |
| Linux | main | x64, arm64 — AppImage and .deb |

**Windows downloads:** `RapidCAM-<version>-win-x64.exe` is THE Windows download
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

## How it updates

Every time it starts, and once a day while it stays open, the app looks for a
newer version and says so in a notice; a check that reached nobody is tried again
an hour later. (3.1.0 and older asked at most once in 24 hours, even across
restarts.) Help ▸ **Check for Updates…** looks at once. Nothing downloads,
closes or reloads until the user presses the button for it, and
`src/ui/leaveForUpdate.ts` runs first: save, or go on with a draft kept, or
cancel; and never while a program is being sent to the machine over USB.

| Install | Asks | Then |
|---|---|---|
| Windows installer | rcamhub.com, then GitHub | downloads the installer, closes, runs it with `--updated` |
| Linux AppImage | same | replaces the AppImage file and starts it again |
| macOS | same | downloads the disk image, closes and opens it; the user drags the app across |
| Linux .deb, unpacked folder | same | a link to the download page |
| Microsoft Store | Microsoft's public catalogue | opens RapidCAM's page in the Store |
| A browser tab | its own address (`src/io/webUpdate.ts`) | offers to refresh |

- **The hub decides what is announced.** `rcamhub.com/api/desktop/latest` is
  baked into every installed copy, and it is ours: `DESKTOP_UPDATE_MESSAGE` and
  `DESKTOP_UPDATE_OFF` there change what every direct download shows, without a
  release. They do not reach Store copies.
- **The file always comes from `jennib/rapidcam-releases`.** The page can name a
  version and nothing else; the shell refuses one that is not newer, and checks
  the size and SHA-256 GitHub lists for the file before and after it waits to be
  installed. There is no code signature to check, so this trusts that repository.
- **File names are now a contract with installed copies.** `assetName` in
  `updater.ts` is compiled into them: change an `artifactName` and every copy
  already out there fails to find its update and falls back to the link.
- **Raising the macOS floor needs care.** Installed copies choose the main build
  on macOS 13 and up. A release that needs 14 would be offered to a Mac on 13,
  which would then refuse to open it. Teach the hub endpoint to answer by
  platform before shipping one (it already receives `?platform`).
- **3.0.0 and older cannot do any of this.** They show the link, once more.
- Not electron-updater: it needs an Apple-signed app on macOS, extra files on
  every release, and node_modules in the package.

## Experimental: live MCP server

`mcpLive.ts` lets an MCP client (Claude Desktop, via `mcp/desktop-bridge.ts`)
act on the design actually open in the running desktop window — read it,
screenshot the real canvas, propose a replacement — instead of the headless
`.rcam` round-trip `mcp/server.ts` already gives an agent
(`validate_rcam` → `post_gcode` → `render_preview` → `open_in_app`).

- Starts only when `!app.isPackaged` (never in a shipped installer), and only
  does anything useful in a dev-mode build: `npm run desktop:dev`, not the
  normal `npm run desktop`. `window.__app` is stripped from production
  bundles, and every tool goes through it. `dist-electron/mcpLive.js` is also
  left out of the installer (`files` in `electron-builder.config.mjs`), so
  loosening that condition would fail on a missing file instead of quietly
  starting an unauthenticated server.
- Tools, whole-document group: `get_open_document` (read-only),
  `screenshot_canvas` (read-only), `apply_edit` (routes through
  `ProjectManager.importFromAgent`, which runs the same check pipeline and
  confirm-and-replace dialog as the AI Assistant paste-import — Ctrl+Z undoes
  it), `post_gcode` (routes through `ProjectManager.postCurrentFile`, the same
  routing/lint/machine-prefs as the Export button, over the open document
  rather than text you pass in).
- Tools, incremental group: `list_generators` / `list_features` (read-only —
  every built-in parametric generator's id/params, and every generator-built
  feature already on the document), `run_generator` / `regenerate_feature`
  (insert a new feature, or edit an existing one in place, via
  `src/generators/index.ts`'s `runGenerator`/`regenerateFeature` — the same
  functions the Insert/Edit dialog itself calls). Both are additive/localized
  enough that they commit straight to the undo stack with no confirm dialog —
  same blast radius as the dialog's own "Update" button, which has none
  either. Changes land and re-solve immediately, visible live in the window as
  they happen; out-of-range params clamp (`Sketch.param`'s own behavior,
  unchanged), an unrecognized param name is ignored and reported back rather
  than failing the call.
- Tools, freehand group: `create_entity` — draw one line/circle/rectangle/
  arc/polyline via `ProjectManager.createEntity`, built on `entityFromSnapshot`
  (`src/model/document.ts`) + `doc.addSelected` — the same additive,
  JSON-in-live-entity-out mechanism `src/model/blockLibrary.ts`'s block-insert
  already uses, not `apply_edit`'s whole-document replace. Same no-confirm-
  dialog reasoning as the incremental group. `radius > 0` and `points.length
  >= 2` are enforced at the schema level; everything else (negative radius,
  zero-area rectangle, zero-length line) is left exactly as tolerant as the
  entity classes already are.
- Tools, history: `undo` / `redo` (routes through the new
  `ProjectManager.liveUndoRedo`, a thin wrapper over the same `undoRedo`
  method Ctrl+Z and the app's own undo button already call). One shared
  history stack — reverts/reapplies whatever the single most recent change
  actually was, agent- or human-made, not scoped to "only what the agent
  did." Reports back cleanly ("Nothing to undo") rather than erroring when
  the stack is exhausted.
- Deliberately no tool that sends a program to a machine, and no tool that
  drives the UI click-by-click otherwise (select/drag/fillet/chamfer/trim/
  offset/etc., or adding constraints) — phase 1 of 4 toward fuller UI control
  (drawing → constraints & dimensions → modify tools → CAM operations), each
  its own follow-up.
- Listens on `127.0.0.1:47823` (override with `RAPIDCAM_MCP_PORT`), no auth —
  fine for a single-user dev machine, not something to carry forward if this
  is ever built out past dev-only. A request is answered only when its `Host`
  is `localhost`, `127.0.0.1` or `[::1]` (and its `Origin`, if a browser sent
  one, is too): a web page open on the same machine can reach 127.0.0.1 through
  DNS rebinding, and the MCP SDK offers that check only as Express middleware.
  If the port is taken, the server logs that and stays off for the run instead
  of crashing the app.
- To use from Claude Desktop: `npm run desktop:dev` in one terminal, then add
  `mcp/desktop-bridge.ts` to `claude_desktop_config.json` (see that file's
  header comment for the exact JSON) — as its own command, not through `npx`
  (resolves `tsx` from Claude Desktop's own cwd, not this repo's
  `node_modules`, and silently falls back to auto-installing a fresh one).
  While the app is not running the bridge lists one placeholder tool,
  `rapidcam_not_running`, whose description says to launch `desktop:dev`;
  calling it once the app is up announces the real tools.

**Tests.** `test/mcpLive.test.ts` runs the real HTTP server and an SDK client
against a fake window (the page script is evaluated, not mocked): the tool list,
that arguments reach the page as data, each tool's reply, the Host/Origin guard
and the listen-error path. `test/mcpDesktopBridge.test.ts` covers the bridge.
Neither drives a real page or a real MCP client, which is what the manual run
below was for.

**Verified 2026-09-28** by hand, called directly against the live HTTP endpoint
(bypassing any MCP client): all eleven tools, including visually
(`screenshot_canvas` after each mutating call) — `apply_edit`'s accept and
decline paths, `post_gcode`'s empty-doc failure and real-G-code success
paths, `run_generator` (default params, a clamped out-of-range param, an
unrecognized param name reported via `unknownParams`), `regenerate_feature`
updating the same feature in place rather than duplicating it,
`create_entity` for all five shapes plus its two schema-level guards
(`radius: 0`, a 1-point polyline), `undo`/`redo` correctly tracking the
shared history stack (including reporting "nothing to undo/redo" cleanly
once exhausted), and unknown `generatorId`/`featureId`/entity errors all
erroring cleanly. **Also verified end to end through a real Claude Desktop
chat**: a plain chat correctly reached for
`run_generator`/`screenshot_canvas`/etc. unprompted, driving the live app
correctly.

One bug caught by this round of testing and fixed: `screenshot_canvas` could
race ahead of the app's own `requestAnimationFrame`-debounced redraw after
several rapid mutating calls (e.g. a handful of `create_entity` in a row),
capturing a stale, partially-drawn frame — `get_open_document` always showed
the correct data even when a screenshot didn't. Fixed by waiting two
animation frames before capturing (see the comment in `screenshot_canvas`'s
handler).

## Verified vs not

Driven for real on Windows 11 (x64), 2026-09-24:
- a `.rcam` passed on the command line (as a double-click does) opens straight
  into the drawing, with no start screen over it; Ctrl+S overwrites that same file
- Web Serial: the port picker lists the machine's real ports with their COM
  names, and `requestPort()` returns the chosen one
- the packaged app (`release/win-unpacked`) serves the schema, fonts and both
  CAM workers from inside `app.asar`
- rcamhub sign-in, against a local hub + Supabase: the popup opens, the main
  process catches the OAuth redirect (`catchOAuthRedirect`), the token is issued
  and `/api/me` answers with it. Signed out, it makes no hub request at all.
  The origin is `app://rapidcam`, which the hub's CORS allow-list names exactly
  — it was `app://rcam` for one build, and the hub refused it.

Driven for real on Windows 11 (x64), 2026-10-03, an unpacked build of the tree
that left `mcpLive.js` out of the package (Electron 44.4.5 from the local cache,
not the 44.5.1 in `package.json`, to avoid a download):
- `app.asar` holds `dist-electron/main.js` and `preload.cjs` and no `mcpLive.js`
  and no `node_modules`; the same packaging with the exclusion removed does hold
  `mcpLive.js`, so the exclusion is what removes it
- launched with its own user-data folder, it loaded `app://rapidcam/index.html`
  with the editor canvas and `window.rcamDesktop`, had no `window.__app`, and
  nothing listened on 47823

Driven for real on Windows 11 (x64), 2026-12-18, a local build (`npm run build`,
`npm run desktop:build`, then `electron .` with its own `--user-data-dir`), driven
over `--remote-debugging-port` with Playwright's `connectOverCDP`:
- plugins (docs/plugins.md): the sandbox page `app://rapidcam/plugin-sandbox.html`
  loads in its opaque-origin iframe and runs plugin workers; a test plugin
  (`e2e/fixtures/cabinet-door-plugin.js`) installed, its parts inserted with
  their toolpaths, no page or console errors, and it was still installed after
  the app was closed and opened again. Not yet tried from a packaged installer,
  where the page is served from inside `app.asar`.

Driven for real on Windows 11 (x64), 2026-12-25: two NSIS installers of this tree
under another name and id, 3.0.0 installed and then updated from inside to 3.1.0.
GitHub's answers were replaced through the debugger; everything after them was real.
- the notice, the download with its progress, Cancel, and a file with the wrong
  checksum (refused, and nothing left in the temp folder)
- with an unsaved drawing: the question, **Install without saving**, the app gone in
  0.6 s, the installer straight to its progress bar and finish page, 3.1.0 started
  from there in the same folder, and the drawing back from the start screen
- without `build/installer.nsh` the installer stopped to ask "Who should this
  application be installed for?" on every update; that file is what answers it
- the real 3.0.0 release has a file and a checksum for all six machines the app asks
  for, and the Store's catalogue answered 2.7.1, the version installed here from it

**Not verified or not done yet:**
- **macOS and Linux builds:** never run. The Mac Edit menu in particular
  (see `installMenu` in `main.ts`) needs checking on real hardware.
- **Code signing:** Windows installers are unsigned (SmartScreen warns on
  downloads; the Microsoft Store version is signed by Microsoft). Mac builds are
  **ad-hoc** signed: Gatekeeper still asks, and **Open Anyway** in System
  Settings ▸ Privacy & Security gets past it. No warning needs an Apple
  Developer ID ($99/yr) plus notarisation — then turn hardened runtime back on.
  Not yet opened on a real Mac.
- **Microsoft Store submission is manual.** `release.yml` builds one
  `RapidCAM-<version>-store.appxbundle` (x64 + arm64) and attaches it to the
  private draft release; the mirror leaves it out of public downloads. You
  upload it in Partner Center by hand. Submitting from CI (`msstore` CLI) needs
  an Entra app with a Partner Center role, and this Individual developer account
  has nowhere to grant one. Bundling verified locally on the 2.0.0 packages
  (makeappx: both architectures in, identity `JennB.Rapidcam`); never yet run in CI.
- **Updating from inside the app** (`updater.ts`, `src/ui/updates.ts`): see
  "How it updates" below for what each kind of install does. The Linux AppImage
  swap and the macOS disk image have only been tested against real files and a
  pretend GitHub (`test/updater.test.ts`), never on those systems. An all-users
  Windows install, which has to ask for an administrator, has not been tried.
- **Release workflow:** ran for v2.0.0 (2026-09-25). The Store-bundle steps were added after it and have not run in CI yet.
- **Storage:** autosave, recents and settings live under the desktop origin,
  separate from the website's. Nothing migrates between the two; users bring
  work across as `.rcam` files.
- **`navigator.serial.getPorts()`** returns no ports (Chrome would return the
  ones the user picked before). The app doesn't call it today. A future
  "reconnect to the last port" feature needs `main.ts` to remember the ports
  the user chose.
