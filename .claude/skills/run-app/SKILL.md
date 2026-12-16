---
name: run-app
description: Launch RapidCAM and drive it as a user would — dev server plus headless Chrome over the DevTools Protocol, with no npm installs. Use when asked to run, start, screenshot or click-verify the app, or to confirm a change works in the real editor rather than only in tests.
---

# Driving RapidCAM by hand

The unit and e2e suites already prove a great deal. What they cannot give you is
the thing a person sees: the shape actually drawn, the number actually in the
properties panel, the toolpath actually previewed. This is how to get that,
with **zero npm installs** — Node 22's global `WebSocket` is enough to speak CDP
to the Chrome that is already on this machine.

Everything below was executed and verified on 2026-09-10. Where a step exists to
dodge a specific failure, the failure is named — those are the parts not to
"simplify".

## 1. Start the dev server

```bash
node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort \
  > /c/tmp/vite.log 2>&1 &
```

`--strictPort` matters: without it Vite silently moves to 5174 when 5173 is
taken, and you drive a *different* server than the one you started. Confirm with
`curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:5173/` before going on.

**Never start this while a test suite is running.** This box has 12 weak cores
and one shared server; see CLAUDE.md.

## 2. Launch Chrome with the debugger open

```bash
"C:/Program Files/Google/Chrome/Application/chrome.exe" \
  --headless=new --remote-debugging-port=9222 \
  --user-data-dir=C:/tmp/cdp-profile --window-size=1500,950 \
  "http://127.0.0.1:5173/" > /c/tmp/chrome.log 2>&1 &
```

The window must be **at least 1024×600** or `showMobileWarning()` blocks
`bootApp()` and you get a page with no app on it.

## 3. Attach

`cdp.mjs` sits beside this file. It gives you `evaluate`, `waitFor`, `shot`,
`click`, `move`, `press`/`letter`/`type`/`enter`/`escape`, and `close`.

**Copy it next to your scripts** and `import { attach, toPx } from "./cdp.mjs"` —
copy, rather than importing it where it lives. An ESM import of a Windows
absolute path fails with `ERR_UNSUPPORTED_ESM_URL_SCHEME` (it wants a `file://`
URL), which is a confusing way to start.

**Every script must end with `process.exit(0)`.** The open WebSocket keeps
Node's event loop alive, so a script that has finished its work still hangs
forever, and it looks exactly like a stuck app.

## 4. Get to a document

A fresh profile opens on the welcome screen. The safety notice
(`.disclaimer-backdrop`, `ui/disclaimerDialog.ts`) only appears the first time a
program would leave the app: Export, Send, tiles. If a drive reaches one of those,
agree to it then:

```js
// Only when an export or send has put the notice up:
await cdp.evaluate(`(() => {
  const box = document.querySelector(".disclaimer-check");
  if (!box) return;
  box.click();
  document.querySelector(".disclaimer-agree").click();
})()`);
```

```js
await cdp.waitFor(`document.querySelector(".welcome-backdrop")`, "welcome");
await cdp.evaluate(`[...document.querySelectorAll(".welcome-card")]
  .find(c => /New Project/i.test(c.textContent)).click()`);
await cdp.waitFor(`document.querySelector("#npd-backdrop .tp-apply-btn")`, "dialog");
await cdp.evaluate(`document.querySelector("#npd-backdrop .tp-apply-btn").click()`);
await cdp.waitFor(`window.__app`, "app booted");
// The analytics banner overlays the bottom of the canvas — dismiss it.
await cdp.evaluate(`[...document.querySelectorAll("button")]
  .find(b => /No thanks/i.test(b.textContent))?.click()`);
```

Poll for `window.__app`; a fixed sleep races the boot.

## 5. The traps

**A pointer move outside the canvas ELEMENT delivers nothing.** The canvas does
not fill the window (measured 56,88 → 1226,825 at 1500×950). A world point below
y=0 can be *below the canvas*, and then the move never happens: on one run 1 of
6 moves landed, the tool's `onPointerMove` never ran, and the gesture committed
a **stale value from the previous gesture**. It looks precisely like a feature
bug. Check every target against `getBoundingClientRect()` first.

**`Input.dispatchKeyEvent` needs `key: "r"`, not `key: "KeyR"`.** `code` is the
physical key; `key` is what the app reads. Get it wrong and the keypress does
nothing at all, with no error. `cdp.letter("r")` handles this.

**Keys are silently dropped when the window is not OS-focused.** `attach()`
sends `Emulation.setFocusEmulationEnabled` for exactly this reason. Don't remove
it.

**The Rect tool makes ONE `rectangle` entity**, not four lines — one click
selects it. Double-click chain-select is for shapes drawn as separate lines, and
it takes the whole connected component, a spur included.

**`cdp.enter()` does NOT commit a plain `<input>`, and that looks exactly like a
broken panel.** Chrome turns Enter into a text field's `change` event off the
**keypress**, and `press()` sends `rawKeyDown`, which produces no keypress. So
every field wired the DOM-standard way — `inp.addEventListener("change", …)`,
which is all of `propertiesBar.ts` — silently keeps its old value while the
input still shows what you typed. It reads as "Enter doesn't commit, Tab does",
a plausible, reportable, *false* bug; it cost a full audit detour. The
type-to-draw field and the CAM dialog have their own `keydown`/Enter handlers,
so those commit fine with `cdp.enter()` — which makes the fault look
field-specific rather than harness-wide. Use this instead:

```js
const realEnter = async (cdp) => {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter",
    code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    text: "\r", unmodifiedText: "\r" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter",
    code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
};
```

The control that settles it in one round trip, and the reason to reach for one
before believing any "the app ignores my input": build a bare `<input>` with a
`change` listener, drive it the same way, and see whether `change` fires at all.

**Editing a `src/` file mid-session used to wedge the page.** Vite HMR triggers
a reload, the app's `beforeunload` raises a native "Leave site?" dialog, and a
native dialog blocks `Runtime.evaluate` — every later call hangs with no error,
which reads as a hung app.

`cdp.mjs` now dismisses dialogs automatically, and that is the only fix there
is: **after the fact there is no way back.** `Page.enable` makes Chrome hand the
dialog to the session that enabled it instead of auto-dismissing it, and a
dialog handed to a session dies with it. Once your script exits, a fresh
connection asking `Page.handleJavaScriptDialog` is answered *"No dialog is
showing"* while the renderer stays blocked — so `attach()` hangs on its own
`Runtime.enable` and there is nothing left to talk to. Relaunching Chrome is
then the only option. (Reproduced deliberately and confirmed both ways on
2026-09-13: same script, `HUNG` before the handler, `2` after.)

Still prefer finishing the drive *before* editing source — the auto-dismiss
keeps the connection alive, but the page you are then driving has reloaded and
lost its document.

## 6. Driving, and checking what happened

Convert model mm to viewport pixels through the app's own viewport:

```js
const p = await toPx(cdp, 100, 60);   // -> { x, y } in viewport px
await cdp.move(p.x, p.y); await cdp.click(p.x, p.y);
```

Modifiers are a bitmask on `click`/`move`: **Alt 1, Ctrl 2, Meta 4, Shift 8.**

Assert against the MODEL as well as the pixels — a screenshot proves it drew,
the model proves it drew the right thing:

```js
await cdp.evaluate(`window.__app.doc.entities.map(e => e.type)`);
```

`private` is not enforced at runtime, so the live tool state is readable and is
the fastest debugger here:

```js
await cdp.evaluate(`(() => { const t = window.__app.tools.active;
  return JSON.stringify({ id: t.id, phase: t.phase, shift: t.shift }); })()`);
```

Vite serves TS by URL, so you can reach any module in-page:
`await import("/src/cam/loops.ts")`.

**When something looks broken, count events before blaming the app.** Wrap the
tool handler and add a capture listener, then compare the two numbers — that is
what exposed the off-canvas trap above in one round trip.

## 7. Clean up — this part is not optional

```js
await cdp.close();          // CDP Browser.close: ONLY the automation instance
```

**Kill the dev server before running Playwright, not after.** `playwright.config.ts`
sets `reuseExistingServer: !process.env.CI`, so locally the suite does not start
its own server — it USES the one this skill told you to start. If yours has been
up across source edits (and after a few HMR reloads it may be serving a module
graph that no longer matches the files), the suite tests that instead, and the
failure mode is a false GREEN. Measured: a deliberately mutated `pointTool.ts`
passed its own e2e guard with a stale server on 5173, and failed the moment the
port was free. The config comments warn about a *leaked* server from a previous
run; a server you started on purpose is the same hazard and easier to forget.

**Never `taskkill /IM chrome.exe`** — the user runs their own Chrome. Then stop
the dev server by the PID holding its port, not by killing node broadly:

```bash
PID=$(netstat -ano | grep ":5173" | grep LISTENING | awk '{print $5}' | head -1)
[ -n "$PID" ] && taskkill //PID $PID //F
```

Finish with `npm run doctor` and expect `0 runaway`. A leaked vite server was
once found burning 1.5 cores and starving every later test run.

## Screenshots

`await cdp.shot("C:/tmp/shots/01-thing.png")` — Node on Windows cannot open
git-bash `/c/...` paths, so write `C:/...`. **Then look at the image.** A blank
frame is a failure to launch, and it reads as success if you only check that the
file exists.
