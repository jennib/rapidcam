import { beforeAll, describe, expect, it, vi } from "vitest";
import { CONTENT_SECURITY_POLICY } from "../electron/contentSecurityPolicy";
import { APP_PERMISSIONS } from "../electron/permissions";

/**
 * The desktop shell's permission and header handlers, run for real.
 *
 * `electron/main.ts` does its wiring at start-up, inside `app.whenReady()`. Nothing else
 * here loads it, because `electron` only exists inside Electron. So this stubs the module,
 * imports `main.ts`, and captures the handlers it installs. Then it calls them the way
 * Chromium would. The permission rules themselves are in electron/permissions.ts and
 * tested there; this proves main.ts routes every request through them.
 */

const seen = vi.hoisted(() => ({
  permissionCheck: undefined as
    | undefined
    | ((webContents: unknown, permission: string, origin: string) => boolean),
  permissionRequest: undefined as
    | undefined
    | ((
        webContents: { getURL(): string },
        permission: string,
        callback: (granted: boolean) => void,
      ) => void),
  headerFilter: undefined as undefined | { urls: string[] },
  headerHandler: undefined as
    | undefined
    | ((
        details: { url: string; responseHeaders?: Record<string, string[]> },
        callback: (response: { responseHeaders?: Record<string, string[]> }) => void,
      ) => void),
}));

vi.mock("electron", () => {
  const noop = () => {};
  const webContents = {
    on: noop,
    once: noop,
    send: noop,
    setWindowOpenHandler: noop,
    getURL: () => "app://rapidcam/index.html",
  };
  class BrowserWindow {
    webContents = webContents;
    on = noop;
    once = noop;
    loadURL = () => Promise.resolve();
    isMinimized = () => false;
    restore = noop;
    focus = noop;
    close = noop;
    static fromWebContents = () => null;
    static getAllWindows = () => [];
  }
  return {
    app: {
      // Packaged, so main.ts does not try to start the dev-only live MCP server.
      isPackaged: true,
      getPath: () => "no-such-folder",
      requestSingleInstanceLock: () => true,
      on: noop,
      whenReady: () => Promise.resolve(),
    },
    BrowserWindow,
    dialog: {
      showErrorBox: noop,
      showMessageBox: () => Promise.resolve({ response: 0 }),
      showMessageBoxSync: () => 0,
    },
    ipcMain: { handle: noop },
    Menu: { setApplicationMenu: noop, buildFromTemplate: noop },
    net: { fetch: noop },
    protocol: { registerSchemesAsPrivileged: noop, handle: noop },
    session: {
      defaultSession: {
        on: noop,
        setPermissionCheckHandler: (h: typeof seen.permissionCheck) => {
          seen.permissionCheck = h;
        },
        setPermissionRequestHandler: (h: typeof seen.permissionRequest) => {
          seen.permissionRequest = h;
        },
        setDevicePermissionHandler: noop,
        webRequest: {
          onHeadersReceived: (filter: { urls: string[] }, handler: typeof seen.headerHandler) => {
            seen.headerFilter = filter;
            seen.headerHandler = handler;
          },
        },
      },
    },
    shell: { openExternal: noop },
  };
});

beforeAll(async () => {
  await import("../electron/main");
  // main.ts installs its handlers inside `app.whenReady().then(...)`, one tick after import.
  await vi.waitFor(() => expect(seen.permissionCheck).toBeDefined());
});

function checkHandler() {
  if (!seen.permissionCheck) throw new Error("main.ts installed no permission check handler");
  return seen.permissionCheck;
}

function requestHandler() {
  if (!seen.permissionRequest) throw new Error("main.ts installed no permission request handler");
  return seen.permissionRequest;
}

/** Ask the request handler the way Chromium does, and return what it answered. */
function askForPermission(permission: string, pageUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    requestHandler()({ getURL: () => pageUrl }, permission, resolve);
  });
}

const OTHER_PERMISSIONS = [
  "notifications",
  "geolocation",
  "media",
  "clipboard-read",
  "pointerLock",
  "keyboardLock",
  "openExternal",
  "fileSystem",
  "usb",
  "hid",
  "local-fonts",
  "unknown",
];

const SIGN_IN_AND_OTHER_SITES = [
  "https://rcamhub.com/",
  "https://kwppgbnlorfoogchthls.supabase.co/auth/v1/authorize?client_id=x",
  "https://editor.rapidcam.app/",
  "https://rapidcam.app/",
  // The host the desktop app used to have. The hub refused it, and it must not pass now.
  "app://rcam/index.html",
];

describe("electron/main.ts: permissions", () => {
  it("the allowlist is exactly the three permissions the app's code raises", () => {
    // Adding one is a change to what the app may ask the OS for. It should be a reviewed one.
    expect([...APP_PERMISSIONS]).toEqual(["serial", "fullscreen", "clipboard-sanitized-write"]);
  });

  it("grants the app's own permissions to the app's own page", async () => {
    // The positive control: without it, the refusals below could be a handler that
    // refuses everything.
    expect(APP_PERMISSIONS.length).toBeGreaterThan(0);
    for (const permission of APP_PERMISSIONS) {
      expect(checkHandler()(null, permission, "app://rapidcam"), `check ${permission}`).toBe(true);
      expect(await askForPermission(permission, "app://rapidcam/index.html"), `request ${permission}`).toBe(true);
    }
  });

  it("refuses every other permission, even on the app's own page", async () => {
    for (const permission of OTHER_PERMISSIONS) {
      expect(checkHandler()(null, permission, "app://rapidcam"), `check ${permission}`).toBe(false);
      expect(await askForPermission(permission, "app://rapidcam/index.html"), `request ${permission}`).toBe(false);
    }
  });

  it("refuses the app's permissions from any other site, the sign-in popup included", async () => {
    for (const url of SIGN_IN_AND_OTHER_SITES) {
      // Chromium names the requesting origin for a check. `URL.origin` is "null" for `app:`,
      // so build it from the scheme and host.
      const { protocol, host } = new URL(url);
      expect(checkHandler()(null, "serial", `${protocol}//${host}`), `check from ${url}`).toBe(false);
      expect(await askForPermission("serial", url), `request from ${url}`).toBe(false);
    }
  });
});

describe("electron/main.ts: Content-Security-Policy", () => {
  it("sends the shared policy, report-only, on the app's own pages only", () => {
    expect(seen.headerFilter?.urls).toEqual(["app://rapidcam/*"]);
  });

  /** What the handler answers for a page at `url`. */
  const answerFor = (url: string) => {
    if (!seen.headerHandler) throw new Error("main.ts installed no headers handler");
    return new Promise<{ responseHeaders?: Record<string, string[]> }>((resolve) => {
      seen.headerHandler?.({ url, responseHeaders: { "content-type": ["text/html"] } }, resolve);
    });
  };

  it("adds the policy and keeps the headers a page already has", async () => {
    expect((await answerFor("app://rapidcam/index.html")).responseHeaders).toEqual({
      "content-type": ["text/html"],
      "Content-Security-Policy-Report-Only": [CONTENT_SECURITY_POLICY],
    });
  });

  // The sandbox page enforces its own policy (inline script by hash, blob: workers);
  // this one there, once enforced, would stop every plugin.
  it("leaves the plugin sandbox page as it is", async () => {
    expect(await answerFor("app://rapidcam/plugin-sandbox.html")).toEqual({});
    // A page whose name only starts the same way is still the app's.
    expect((await answerFor("app://rapidcam/plugin-sandbox-notes.html")).responseHeaders).toHaveProperty(
      "Content-Security-Policy-Report-Only",
    );
  });
});
