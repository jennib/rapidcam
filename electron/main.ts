/**
 * RapidCAM desktop — the Electron main process.
 *
 * The desktop app is the web app, unchanged: this file serves the same `dist/`
 * the website serves and adds only what a browser tab cannot do — a window, a
 * file association, and a port picker for Web Serial. Anything the renderer
 * needs from here goes through the narrow bridge in `preload.cts`; the page
 * itself has no Node access.
 *
 * Why Electron and not a system-webview shell (Tauri, Electrobun, Wails): those
 * render with WebKit on macOS and Linux, and WebKit does not implement Web
 * Serial — `src/io/webserial.ts` would need a native rewrite there — and the
 * e2e suite only ever proves the app on Chromium. Electron ships Chromium on
 * all three platforms, so the tested engine is the shipped engine.
 */
import { readFile, stat, writeFile } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  net,
  protocol,
  session,
  shell,
  type WebContents,
} from "electron";
import {
  AI_TIMEOUT_MS,
  ANTHROPIC_URL,
  ANTHROPIC_VERSION,
  type AiReply,
  anthropicBody,
  failureFor,
  isAiRequest,
  replyText,
} from "./aiRequest.js";
import { aiKeyStatus, clearAiKey, loadAiKey, saveAiKey } from "./aiKey.js";

const here = dirname(fileURLToPath(import.meta.url));
/** The web build. `dist-electron/` sits beside `dist/` in the repo and in the package. */
const WEB_ROOT = resolve(here, "..", "dist");

/**
 * The app is served from `app://rapidcam/`, not `file://`. A `file://` page has an
 * opaque origin: module workers (the G-code and raster workers) refuse to load,
 * the absolute fetches the app makes (`/schema/…`, `/fonts/…`) resolve to the
 * filesystem root, and IndexedDB autosave has nowhere stable to live. A
 * standard, secure custom scheme behaves like an https origin for all of that.
 *
 * NOTE: this origin's storage (autosave, recents, settings) is separate from the
 * website's. Nothing migrates between them — a user moving from the site to the
 * desktop app brings their work across as .rcam files.
 */
const SCHEME = "app";
// The hub's CORS allow-list names this exact origin (rcamhub lib/cors.ts,
// TOKEN_APP_ORIGINS) — change one and the desktop app can no longer sign in
// or save. It was "rcam" for one build and the hub refused it: caught by
// driving the desktop sign-in against a local hub.
const HOST = "rapidcam";
const APP_ORIGIN = `${SCHEME}://${HOST}`;

/**
 * Origins a page may open as a real child window, because the app talks to them
 * through `window.opener` (the G-code editor hand-off). Every other link opens
 * in the user's browser — rcamhub.com included: it was here for the old cookie
 * sign-in popup, and kept "Open it on rcamhub" opening inside a bare app window.
 * The OAuth sign-in popup is allowed by its window NAME (SIGN_IN_WINDOW) instead.
 */
const POPUP_ORIGINS = new Set(["https://editor.rapidcam.app"]);

/**
 * Whether `url` is one of our own pages. Compared by protocol and host, NOT by
 * `new URL(url).origin`: Node's URL gives a non-special scheme like `app:` the
 * origin `"null"`, so an origin check here would treat the app as foreign.
 */
function isAppUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === `${SCHEME}:` && u.host === HOST;
  } catch {
    return false;
  }
}

/** Hand a web link to the user's browser — and nothing else (no `file:`, no custom schemes). */
function openInBrowser(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

/** Serve `dist/` under `app://rapidcam/`, refusing anything that escapes it. */
function serveWebRoot(): void {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== HOST) return new Response("Not found", { status: 404 });
    let path = normalize(join(WEB_ROOT, decodeURIComponent(url.pathname)));
    const rel = relative(WEB_ROOT, path);
    if (rel.startsWith("..") || isAbsolute(rel) || resolve(WEB_ROOT, rel) !== path) {
      return new Response("Forbidden", { status: 403 });
    }
    try {
      if ((await stat(path)).isDirectory()) path = join(path, "index.html");
    } catch {
      return new Response("Not found", { status: 404 });
    }
    return net.fetch(pathToFileURL(path).toString());
  });
}

// ─── Files opened from the OS (double-click, "Open with", drag onto the icon) ──

/**
 * Paths the renderer may write back to. A renderer can only overwrite a file
 * this process handed it — never an arbitrary path — so a compromised page
 * cannot use the bridge to write anywhere on disk.
 */
const writablePaths = new Set<string>();

/** Opened before the window was ready to receive them (macOS `open-file` fires early). */
const pendingOpens: string[] = [];
let mainWindow: BrowserWindow | null = null;
let rendererReady = false;

function rcamPathsIn(argv: readonly string[]): string[] {
  return argv.filter((a) => extname(a).toLowerCase() === ".rcam" && !a.startsWith("-"));
}

async function sendOpenFile(path: string): Promise<void> {
  if (!mainWindow || !rendererReady) {
    pendingOpens.push(path);
    return;
  }
  try {
    const text = await readFile(path, "utf8");
    writablePaths.add(path);
    mainWindow.webContents.send("rcam:open-file", { path, name: basename(path), text });
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } catch (e) {
    dialog.showErrorBox("Could not open file", `${path}\n\n${(e as Error).message}`);
  }
}

/**
 * Only our own page may use the bridge. A popup opened with `window.open` (the
 * hub sign-in, the G-code editor) can inherit the opener's preload, so an
 * external site could otherwise reach these handlers.
 */
function fromApp(e: IpcMainInvokeEvent): boolean {
  return e.sender === mainWindow?.webContents && isAppUrl(e.senderFrame?.url ?? "");
}

ipcMain.handle("rcam:renderer-ready", (e) => {
  if (!fromApp(e)) return;
  rendererReady = true;
  for (const p of pendingOpens.splice(0)) void sendOpenFile(p);
});

ipcMain.handle("rcam:write-file", async (e, path: unknown, text: unknown) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  if (typeof path !== "string" || typeof text !== "string" || !writablePaths.has(path)) {
    throw new Error("rcam: write refused — not a file this window opened");
  }
  await writeFile(path, text, "utf8");
});

ipcMain.handle("rcam:read-file", async (e, path: unknown) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  if (typeof path !== "string" || !writablePaths.has(path)) {
    throw new Error("rcam: read refused — not a file this window opened");
  }
  return readFile(path, "utf8");
});

// Read-only, so it answers only the app window like the rest, but carries
// nothing a page could misuse. `process.windowsStore` is Electron's own flag
// for an MSIX/AppX install: that build is updated by the Store, so the
// renderer's "newer version available" notice stays quiet there.
ipcMain.handle("rcam:app-info", (e) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  return { store: Boolean(process.windowsStore) };
});

// ─── AI planner (desktop only) ───────────────────────────────────────────────

/**
 * The user's own Anthropic key, for refining Suggest Toolpaths. The key is
 * encrypted by the OS (electron/aiKey.ts) and is never returned to the page. The
 * one AI call is `rcam:ai-suggest`, and it is made here, with the key.
 */
ipcMain.handle("rcam:ai-status", (e) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  return aiKeyStatus();
});

ipcMain.handle("rcam:ai-save-key", async (e, key: unknown) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  if (typeof key !== "string") throw new Error("rcam: key refused — not text");
  await saveAiKey(key);
});

ipcMain.handle("rcam:ai-clear-key", async (e) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  await clearAiKey();
});

ipcMain.handle("rcam:ai-suggest", async (e, body: unknown): Promise<AiReply> => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  if (!isAiRequest(body)) throw new Error("rcam: AI request refused — malformed or too large");
  const key = await loadAiKey();
  if (!key) return { ok: false, reason: "no-key" };
  let res: Response;
  try {
    res = await net.fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: anthropicBody(body),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "network" };
  }
  if (!res.ok) return { ok: false, reason: failureFor(res.status) };
  const text = replyText(await res.json().catch(() => null));
  return text === null ? { ok: false, reason: "other" } : { ok: true, text };
});

// ─── Web Serial ────────────────────────────────────────────────────────────────

/**
 * Chrome shows its own port chooser for `navigator.serial.requestPort()`;
 * Electron has none and cancels the request unless the app answers
 * `select-serial-port`. This is that chooser, as a native dialog.
 */
function installSerialChooser(): void {
  session.defaultSession.on("select-serial-port", (event, portList, wc, callback) => {
    event.preventDefault();
    // Attached to the app window: a sheet on macOS, and on Windows it cannot
    // fall behind the app — unparented, it did, and the connect looked hung.
    const parent = BrowserWindow.fromWebContents(wc) ?? mainWindow;
    const show = (opts: Electron.MessageBoxOptions) =>
      parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts);
    if (portList.length === 0) {
      void show({
        type: "info",
        message: "No serial ports found",
        detail: "Connect the machine's USB cable and try again.",
      });
      callback("");
      return;
    }
    // Name AND port, as Chrome's own chooser does. The display name alone can be
    // as useless as "Bluetooth Peripheral Device" — measured, on this machine.
    const labels = portList.map((p) =>
      p.displayName && p.portName
        ? `${p.displayName} (${p.portName})`
        : p.displayName || p.portName || p.portId,
    );
    void show({
      type: "question",
      message: "Connect to which port?",
      buttons: [...labels, "Cancel"],
      cancelId: labels.length,
      noLink: true,
    }).then(({ response }) =>
      callback(response < portList.length ? portList[response].portId : ""),
    );
  });

  // Our own page may use the device APIs it asks for; nothing else may.
  // Chromium reports our origin as "app://rapidcam"; `isAppUrl` accepts it as-is.
  session.defaultSession.setPermissionCheckHandler((_wc, _perm, origin) => isAppUrl(origin));
  session.defaultSession.setPermissionRequestHandler((wc, _perm, callback) =>
    callback(isAppUrl(wc.getURL())),
  );
  // No STANDING device grants: a port is usable only once the user picked it in
  // the chooser above, exactly as in Chrome. Granting by origin here made
  // `navigator.serial.getPorts()` return every port on the machine — measured,
  // 4 ports after one was chosen — so anything that ever reconnects to "the
  // last port" would pick one nobody chose.
  session.defaultSession.setDevicePermissionHandler(() => false);
}

// ─── Menu ─────────────────────────────────────────────────────────────────────

/**
 * RapidCAM draws its own menu bar (File / Edit / Insert / …) inside the page, so
 * Electron's default one — a second File / Edit / View / Window above it — is
 * removed on Windows and Linux. It also carried Reload and Force Reload, which
 * would throw away an unsaved drawing on a stray Ctrl+R.
 *
 * macOS is different: the menu bar belongs to the system, and without an Edit
 * menu Cmd+C / Cmd+V do nothing in text fields there. So the Mac keeps the
 * minimum — the app menu (About, Hide, Quit), Edit and Window — and no View
 * menu, for the same reload reason. UNVERIFIED on a Mac: whether the Edit
 * menu's Cmd+Z / Cmd+C take the key before the page's own undo and copy of
 * entities does. Check that on real hardware before shipping the Mac build.
 */
function installMenu(): void {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]),
  );
}

// ─── Window ──────────────────────────────────────────────────────────────────

/**
 * The rcamhub sign-in popup (src/io/hubAuth.ts). The page opens it as a blank
 * window with this name and then points it at Supabase's authorize endpoint, so
 * neither its first URL nor its origin identifies it — the name does.
 */
const SIGN_IN_WINDOW = "rapidcam-signin";

/**
 * Where the sign-in's redirect points (hubAuth.ts `DESKTOP_REDIRECT_URI`). The
 * desktop app never LOADS it: the navigation is caught here, the query (the
 * one-time code and state) goes to the app window, and the popup closes.
 */
const OAUTH_REDIRECT = "https://rapidcam.app/";

function isOAuthRedirect(url: string): boolean {
  if (!url.startsWith(OAUTH_REDIRECT)) return false;
  const q = new URL(url).searchParams;
  return q.has("state") && (q.has("code") || q.has("error"));
}

/** Watch a sign-in popup for the redirect, and hand it to the app instead of loading it. */
function catchOAuthRedirect(popup: BrowserWindow): void {
  const intercept = (event: { preventDefault(): void }, url: string) => {
    if (!isOAuthRedirect(url)) return;
    event.preventDefault();
    mainWindow?.webContents.send("rcam:oauth-callback", new URL(url).search);
    popup.close();
  };
  // A server redirect (Supabase answering at once, already consented) and a
  // page navigation (the consent page's Connect) arrive as different events.
  popup.webContents.on("will-redirect", intercept);
  popup.webContents.on("will-navigate", intercept);
}

function lockDownNavigation(wc: WebContents): void {
  wc.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      openInBrowser(url);
    }
  });
  wc.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === SIGN_IN_WINDOW && (url === "about:blank" || url === "")) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          webPreferences: {
            preload: undefined,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
        },
      };
    }
    let origin = "";
    try {
      origin = new URL(url).origin;
    } catch {
      return { action: "deny" };
    }
    if (POPUP_ORIGINS.has(origin)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          // No preload: an external page gets no `window.rcamDesktop`. The
          // IPC handlers ALSO check the sender, in case this is ever inherited.
          webPreferences: {
            preload: undefined,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
        },
      };
    }
    openInBrowser(url);
    return { action: "deny" };
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 600,
    show: false,
    title: "RapidCAM",
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  lockDownNavigation(mainWindow.webContents);
  mainWindow.webContents.on("did-create-window", (child, { frameName }) => {
    if (frameName === SIGN_IN_WINDOW) catchOAuthRedirect(child);
  });
  // The app's `beforeunload` guard asks for a confirm only while the drawing is
  // dirty. A browser turns that into "Leave site?"; Electron shows NOTHING and
  // just refuses to close, so the window looks broken. This is that prompt.
  mainWindow.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow!, {
      type: "warning",
      message: "Discard unsaved changes?",
      detail: "The drawing has changes that have not been saved to a file.",
      buttons: ["Discard and close", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice === 0) event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
    rendererReady = false;
  });
  void mainWindow.loadURL(`${APP_ORIGIN}/index.html`);
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────

// One window, one process: a second launch (double-clicking another .rcam)
// hands its file to the running app instead of starting a second copy.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    for (const p of rcamPathsIn(argv)) void sendOpenFile(p);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // macOS delivers files through this event, possibly before `ready`.
  app.on("open-file", (event, path) => {
    event.preventDefault();
    void sendOpenFile(path);
  });

  void app.whenReady().then(async () => {
    installMenu();
    serveWebRoot();
    installSerialChooser();
    createWindow();
    // Windows and Linux pass the file on the command line.
    for (const p of rcamPathsIn(process.argv.slice(1))) void sendOpenFile(p);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });

    // Experimental: an MCP server an AI client can drive this live window
    // through (electron/mcpLive.ts). `!isPackaged` means this can only ever
    // run from `electron .` in a checkout, never a shipped installer.
    if (!app.isPackaged) {
      const { startLiveMcpServer } = await import("./mcpLive.js");
      const stopLiveMcp = startLiveMcpServer(() => mainWindow);
      app.on("before-quit", () => void stopLiveMcp());
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
