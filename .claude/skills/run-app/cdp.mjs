// Minimal Chrome DevTools Protocol driver — no npm installs.
// Node 22's global WebSocket is enough to speak CDP.
import { writeFileSync } from "node:fs";

const DEBUG_PORT = 9222;

export async function attach() {
  // Find the page target Chrome opened.
  let targets;
  for (let i = 0; i < 60; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
      if (targets.some((t) => t.type === "page")) break;
    } catch {
      /* chrome not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const page = targets.find((t) => t.type === "page");
  if (!page) throw new Error("no page target — did Chrome start?");

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      return;
    }
    // Dismiss native dialogs the moment Chrome offers one, or the renderer
    // stops answering and every later call hangs with no error.
    //
    // The one that actually happens: edit a `src/` file mid-drive, Vite HMR
    // reloads the page, and the app's `beforeunload` raises "Leave site?".
    //
    // This MUST be automatic, because after the fact there is no way back.
    // `Page.enable` (above) makes Chrome hand the dialog to THIS session rather
    // than auto-dismissing it, and a dialog handed to a session dies with it —
    // a fresh connection asking `Page.handleJavaScriptDialog` is told
    // "No dialog is showing" while the renderer stays blocked forever.
    // Verified by reproducing the wedge deliberately, 2026-09-13.
    if (msg.method === "Page.javascriptDialogOpening") {
      ws.send(JSON.stringify({ id: ++id, method: "Page.handleJavaScriptDialog", params: { accept: true } }));
    }
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const myId = ++id;
      pending.set(myId, { res, rej });
      ws.send(JSON.stringify({ id: myId, method, params }));
    });

  await send("Runtime.enable");
  await send("Page.enable");
  // Keys are SILENTLY DROPPED when the window isn't OS-focused; this makes
  // dispatch reliable regardless of what else has focus.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });

  /** Evaluate an expression in the page and return its value. */
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw new Error("page threw: " + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails));
    return r.result.value;
  };

  /** Poll until the expression is truthy. */
  const waitFor = async (expression, label = expression, ms = 20000) => {
    const t0 = Date.now();
    for (;;) {
      if (await evaluate(`Boolean(${expression})`)) return;
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for: ${label}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  };

  const shot = async (path) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(path, Buffer.from(data, "base64"));
    return path;
  };

  /** A real trusted mouse click at viewport coords. */
  const click = async (x, y, modifiers = 0) => {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: 1,
        clickCount: 1,
        modifiers,
      });
    }
  };
  const move = async (x, y, modifiers = 0) =>
    send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, modifiers });

  /**
   * A trusted key press. `key` is what the app sees ("r", "Enter"); `code` is
   * the physical key ("KeyR"); `vk` the Windows virtual-key code. Sending
   * key: "KeyR" instead of "r" is silently ignored by shortcut handlers.
   */
  const press = async (key, code, vk, modifiers = 0) => {
    const isChar = key.length === 1;
    await send("Input.dispatchKeyEvent", {
      type: isChar ? "keyDown" : "rawKeyDown",
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
      ...(isChar ? { text: key, unmodifiedText: key } : {}),
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
    });
  };

  const letter = (ch) => press(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0));
  const type = async (text) => {
    for (const ch of text) {
      const vk = /[0-9]/.test(ch) ? ch.charCodeAt(0) : /[a-z]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : 0;
      const code = /[0-9]/.test(ch) ? `Digit${ch}` : /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : "";
      await press(ch, code, vk);
    }
  };
  const enter = () => press("Enter", "Enter", 13);
  const escape = () => press("Escape", "Escape", 27);

  const close = () => send("Browser.close").catch(() => {});

  return { send, evaluate, waitFor, shot, click, move, press, letter, type, enter, escape, close };
}

/** Model mm -> viewport px, through the app's own viewport. */
export const toPx = (cdp, x, y) =>
  cdp.evaluate(`(() => {
    const a = window.__app;
    const p = a.view.worldToScreen({ x: ${x}, y: ${y} });
    const r = a.canvas.getBoundingClientRect();
    return { x: Math.round(r.left + p.x), y: Math.round(r.top + p.y) };
  })()`);
