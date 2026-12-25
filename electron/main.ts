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
import { existsSync } from "node:fs";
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
import { APP_ORIGIN, HOST, isAppUrl, SCHEME } from "./appOrigin.js";
import { CONTENT_SECURITY_POLICY, sendsAppPolicy } from "./contentSecurityPolicy.js";
import { appMayUse } from "./permissions.js";
import { clearDownloads, latestStoreVersion, STORE_PAGE, Updater } from "./updater.js";

const here = dirname(fileURLToPath(import.meta.url));
/** The web build. `dist-electron/` sits beside `dist/` in the repo and in the package. */
const WEB_ROOT = resolve(here, "..", "dist");

/**
 * Origins a page may open as a real child window, because the app talks to them
 * through `window.opener` (the G-code editor hand-off). Every other link opens
 * in the user's browser — rcamhub.com included: it was here for the old cookie
 * sign-in popup, and kept "Open it on rcamhub" opening inside a bare app window.
 * The OAuth sign-in popup is allowed by its window NAME (SIGN_IN_WINDOW) instead.
 */
const POPUP_ORIGINS = new Set(["https://editor.rapidcam.app"]);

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
// renderer asks the Store, not GitHub, whether there is a newer one.
ipcMain.handle("rcam:app-info", (e) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  return { store: Boolean(process.windowsStore), update: updater().method };
});

// ─── Updates (updater.ts) ─────────────────────────────────────────────────────

let theUpdater: Updater | null = null;

function updater(): Updater {
  theUpdater ??= new Updater({
    facts: {
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
      store: Boolean(process.windowsStore),
      appImage: process.env.APPIMAGE,
      hasUninstaller: existsSync(
        join(dirname(process.execPath), `Uninstall ${basename(process.execPath)}`),
      ),
      systemVersion: process.getSystemVersion(),
    },
    current: app.getVersion(),
    tempDir: app.getPath("temp"),
    // Electron's, not Node's: it goes through the system's proxy, as the page does.
    fetch: (url, init) => net.fetch(url, init),
    openPath: (file) => shell.openPath(file),
    releaseLock: () => app.releaseSingleInstanceLock(),
    quit: () => {
      // The page asked about unsaved work before it asked for this, so its
      // `beforeunload` guard must not ask again and hold the app open:
      // `destroy()` skips it. Settings written a moment ago go to disk first.
      session.defaultSession.flushStorageData();
      mainWindow?.destroy();
      app.quit();
    },
  });
  return theUpdater;
}

/** Progress goes to the page this often at most: a download arrives in thousands of pieces. */
const PROGRESS_MS = 100;

ipcMain.handle("rcam:update-download", (e, version: unknown) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  let last = 0;
  return updater().download(version, (p) => {
    const now = Date.now();
    if (now - last < PROGRESS_MS && p.received < p.total) return;
    last = now;
    mainWindow?.webContents.send("rcam:update-progress", p);
  });
});

ipcMain.handle("rcam:update-cancel", (e) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  updater().cancel();
});

ipcMain.handle("rcam:update-install", (e) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  return updater().install();
});

ipcMain.handle("rcam:store-version", (e) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  return latestStoreVersion((url, init) => net.fetch(url, init));
});

// Its own handler, with the address fixed here: `openInBrowser` refuses every
// scheme but http(s), and the page should not be able to name another.
ipcMain.handle("rcam:open-store", async (e) => {
  if (!fromApp(e)) throw new Error("rcam: bridge refused — not the app window");
  await shell.openExternal(STORE_PAGE);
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

  // Our own page may use the permissions it asks for, and nothing else may
  // (electron/permissions.ts lists them). Chromium reports our origin as
  // "app://rapidcam" for a check; a request is judged by the window's own URL.
  session.defaultSession.setPermissionCheckHandler((_wc, perm, origin, details) =>
    appMayUse(perm, origin, details),
  );
  session.defaultSession.setPermissionRequestHandler((wc, perm, callback, details) =>
    callback(appMayUse(perm, wc.getURL(), details)),
  );
  // No STANDING device grants: a port is usable only once the user picked it in
  // the chooser above, exactly as in Chrome. Granting by origin here made
  // `navigator.serial.getPorts()` return every port on the machine — measured,
  // 4 ports after one was chosen — so anything that ever reconnects to "the
  // last port" would pick one nobody chose.
  session.defaultSession.setDevicePermissionHandler(() => false);
}

// ─── Content-Security-Policy ──────────────────────────────────────────────────

/**
 * The website's policy (electron/contentSecurityPolicy.ts), on the app's own pages.
 * Report-only, like the website's. Scoped to `app://rapidcam/*`, so the sign-in popup
 * and the G-code editor, which are other sites, keep the policy they send. Not on the
 * plugin sandbox page, which enforces its own (see {@link sendsAppPolicy}).
 */
function reportContentSecurityPolicy(): void {
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: [`${APP_ORIGIN}/*`] },
    (details, callback) => {
      if (!sendsAppPolicy(new URL(details.url).pathname)) {
        callback({});
        return;
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy-Report-Only": [CONTENT_SECURITY_POLICY],
        },
      });
    },
  );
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
    reportContentSecurityPolicy();
    installSerialChooser();
    createWindow();
    // An installer the last update left behind. Before any new download.
    void clearDownloads(app.getPath("temp"));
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
