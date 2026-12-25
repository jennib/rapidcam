// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateMethod, UpdateProgress, UpdateResult } from "../electron/updater";
import { readUpdateState } from "../src/io/updateCheck";
import { entryFiles, newerWebBuild, WEB_CHECK_INTERVAL_MS } from "../src/io/webUpdate";
import { serialEngine } from "../src/io/webserial";

/**
 * Updating, as the user goes through it (ui/updates.ts). The rules under test: nothing
 * downloads, closes or reloads until its button is pressed; unsaved work is dealt with
 * first; never while a program is being sent to the machine.
 */

const HUB_REPLY = { version: "99.0.0", url: "https://rcamhub.com/download", message: null };

interface Fake {
  bridge: Record<string, unknown>;
  calls: string[];
  finish(r: UpdateResult): void;
  progress(p: UpdateProgress): void;
  install: UpdateResult;
}

function desktop(method: UpdateMethod): Fake {
  let finish: (r: UpdateResult) => void = () => {};
  let onProgress: (p: UpdateProgress) => void = () => {};
  const f: Fake = {
    calls: [],
    finish: (r) => finish(r),
    progress: (p) => onProgress(p),
    install: { ok: true },
    bridge: {
      platform: "win32",
      appInfo: async () => ({ store: method === "store", update: method }),
      updates: {
        download: (v: string) => {
          f.calls.push(`download ${v}`);
          return new Promise<UpdateResult>((r) => {
            finish = r;
          });
        },
        cancel: async () => {
          f.calls.push("cancel");
          finish({ ok: false, reason: "cancelled" });
        },
        install: async () => {
          f.calls.push("install");
          return f.install;
        },
        onProgress: (cb: typeof onProgress) => {
          onProgress = cb;
          return () => {};
        },
        storeVersion: async () => "99.0.0",
        openStore: async () => void f.calls.push("open store"),
      },
    },
  };
  (window as unknown as { rcamDesktop?: unknown }).rcamDesktop = f.bridge;
  return f;
}

function makeProject(dirty: boolean) {
  const p = {
    isDirty: dirty,
    currentFileName: "Bracket",
    did: [] as string[],
    /** What a save does: succeed, or be cancelled in the file picker. */
    saves: true,
    async fileSave() {
      p.did.push("save");
      if (p.saves) p.isDirty = false;
    },
    async flushAutosave() {
      p.did.push("draft");
    },
    allowLeaving: () => void p.did.push("allow leaving"),
  };
  return p;
}

const box = () => document.querySelector<HTMLElement>(".update-notice");
const press = (label: string) => {
  const b = [...document.querySelectorAll<HTMLElement>(".update-notice button, .update-notice a, .tp-dialog button")].find(
    (x) => x.textContent === label,
  );
  if (!b) throw new Error(`no "${label}" in: ${document.body.textContent}`);
  b.click();
};
const settle = () => vi.advanceTimersByTimeAsync(0);

let ui: typeof import("../src/ui/updates");
let stop: () => void = () => {};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  localStorage.clear();
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  // The pages parsed below name stylesheets that do not exist; do not go and say so.
  (window as unknown as { happyDOM: { settings: Record<string, unknown> } }).happyDOM.settings
    .handleDisabledFileLoadingAsSuccess = true;
  (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = () => {};
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(HUB_REPLY))));
  ui = await import("../src/ui/updates");
});
afterEach(() => {
  stop();
  stop = () => {};
  delete (window as unknown as { rcamDesktop?: unknown }).rcamDesktop;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function startDesktop(method: UpdateMethod, dirty = false) {
  const f = desktop(method);
  const project = makeProject(dirty);
  stop = ui.startUpdateChecks(project);
  await vi.advanceTimersByTimeAsync(5000);
  return { f, project };
}

async function downloaded(method: UpdateMethod, dirty: boolean) {
  const s = await startDesktop(method, dirty);
  press("Update now");
  await settle();
  s.f.finish({ ok: true });
  await settle();
  return s;
}

describe("desktop: from the notice to the installer", () => {
  it("says there is one and does nothing by itself, however long it is left", async () => {
    const { f } = await startDesktop("installer");
    expect(box()?.textContent).toContain("RapidCAM 99.0.0 is available");
    expect(box()?.getAttribute("role")).toBe("status");
    await vi.advanceTimersByTimeAsync(26 * 60 * 60 * 1000);
    expect(f.calls).toEqual([]);
    expect(document.querySelectorAll(".update-notice")).toHaveLength(1);
  });

  it("asks at every start, then once a day while it stays open", async () => {
    const asked = () => vi.mocked(fetch).mock.calls.length;
    await startDesktop("installer");
    expect(asked()).toBe(1);
    stop();
    await startDesktop("installer"); // closed and opened again, seconds later
    expect(asked()).toBe(2);
    await vi.advanceTimersByTimeAsync(23 * 60 * 60 * 1000);
    expect(asked()).toBe(2);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(asked()).toBe(3);
  });

  it("started offline: tries again within the hour, not the next day", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    await startDesktop("installer");
    expect(box()).toBeNull();
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify(HUB_REPLY)));
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(box()?.textContent).toContain("RapidCAM 99.0.0 is available");
  });

  it("Update now downloads, shows how far along it is, and then asks before closing", async () => {
    const { f, project } = await startDesktop("installer");
    press("Update now");
    await settle();
    expect(f.calls).toEqual(["download 99.0.0"]);
    f.progress({ received: 43_000_000, total: 118_000_000 });
    expect(box()?.textContent).toContain("43 of 118 MB");
    expect(box()?.querySelector("progress")?.value).toBeCloseTo(43 / 118);

    f.finish({ ok: true });
    await settle();
    expect(box()?.textContent).toContain("ready to install");
    expect(box()?.textContent).toContain("RapidCAM closes");
    await vi.advanceTimersByTimeAsync(26 * 60 * 60 * 1000); // a check must not cover it up
    expect(box()?.textContent).toContain("ready to install");
    expect(f.calls).toEqual(["download 99.0.0"]);

    press("Close and install");
    await settle();
    expect(f.calls).toEqual(["download 99.0.0", "install"]);
    expect(project.did).toEqual([]); // nothing unsaved, so nothing asked
  });

  it("Cancel stops the download and takes the notice away", async () => {
    const { f } = await startDesktop("installer");
    press("Update now");
    await settle();
    press("Cancel");
    await settle();
    expect(f.calls).toEqual(["download 99.0.0", "cancel"]);
    expect(box()).toBeNull();
  });

  it("a failed download says why, and offers to try again or get it by hand", async () => {
    const { f } = await startDesktop("installer");
    press("Update now");
    await settle();
    f.finish({ ok: false, reason: "network" });
    await settle();
    expect(box()?.textContent).toContain("was not installed");
    expect(box()?.textContent).toContain("internet connection");
    expect(box()?.querySelector("a")?.href).toBe("https://rcamhub.com/download");
    press("Try again");
    await settle();
    expect(f.calls).toEqual(["download 99.0.0", "download 99.0.0"]);
  });

  it("an installer that would not start: the app is still here and says so", async () => {
    const { f } = await downloaded("installer", false);
    f.install = { ok: false, reason: "failed" };
    press("Close and install");
    await settle();
    expect(box()?.textContent).toContain("was not installed");
  });

  it("a copy that cannot update itself still gets the link", async () => {
    await startDesktop("none");
    expect(box()?.querySelector<HTMLAnchorElement>("a.update-notice-get")?.href).toBe(
      "https://rcamhub.com/download",
    );
  });

  it("'Later' is remembered, and Help ▸ Check for Updates brings it back", async () => {
    await startDesktop("installer");
    press("Later");
    expect(readUpdateState().dismissed).toBe("99.0.0");
    await vi.advanceTimersByTimeAsync(26 * 60 * 60 * 1000);
    expect(box()).toBeNull();
    await ui.checkForUpdatesNow();
    expect(box()?.textContent).toContain("99.0.0");
  });

  it("Check for Updates always answers: up to date, or could not ask", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...HUB_REPLY, version: "0.0.1" }))));
    await startDesktop("installer");
    expect(document.querySelector(".toast")).toBeNull(); // the automatic one stays quiet
    await ui.checkForUpdatesNow();
    expect(document.querySelector(".toast")?.textContent).toContain("No newer version");

    document.querySelector(".toast")?.remove();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    await ui.checkForUpdatesNow();
    expect(document.querySelector(".toast")?.textContent).toContain("Could not check");
  });
});

describe("unsaved work comes first", () => {
  it("Save and install: saves, then installs", async () => {
    const { f, project } = await downloaded("installer", true);
    press("Close and install");
    await settle();
    expect(f.calls).not.toContain("install"); // asking, not doing
    expect(document.querySelector(".tp-dialog")?.textContent).toContain('"Bracket" has changes');
    press("Save and install");
    await settle();
    expect(project.did).toEqual(["save"]);
    expect(f.calls).toContain("install");
  });

  it("a save that did not happen (the picker was closed) stops the install", async () => {
    const { f, project } = await downloaded("installer", true);
    project.saves = false;
    press("Close and install");
    await settle();
    press("Save and install");
    await settle();
    expect(project.did).toEqual(["save"]);
    expect(f.calls).not.toContain("install");
    expect(box()?.textContent).toContain("ready to install"); // still there to press again
  });

  it("Install without saving: keeps a draft first", async () => {
    const { f, project } = await downloaded("installer", true);
    press("Close and install");
    await settle();
    press("Install without saving");
    await settle();
    expect(project.did).toEqual(["draft"]);
    expect(f.calls).toContain("install");
  });

  it("Cancel leaves everything as it was", async () => {
    const { f, project } = await downloaded("installer", true);
    press("Close and install");
    await settle();
    press("Cancel");
    await settle();
    expect(project.did).toEqual([]);
    expect(f.calls).not.toContain("install");
  });

  it("never while a program is being sent to the machine, saved or not", async () => {
    const { serialEngine: engine } = await import("../src/io/webserial");
    const running = vi.spyOn(engine, "isStreamActive").mockReturnValue(true);
    const { f } = await downloaded("installer", false);
    press("Close and install");
    await settle();
    expect(f.calls).not.toContain("install");
    expect(document.querySelector(".error-notice")?.textContent).toContain("being sent to your machine");
    running.mockReturnValue(false);
    press("Close and install");
    await settle();
    expect(f.calls).toContain("install");
  });

  it("nor when a program was started while the question was on screen", async () => {
    const { serialEngine: engine } = await import("../src/io/webserial");
    const running = vi.spyOn(engine, "isStreamActive").mockReturnValue(false);
    const { f } = await downloaded("installer", true);
    press("Close and install");
    await settle();
    running.mockReturnValue(true);
    press("Save and install");
    await settle();
    expect(f.calls).not.toContain("install");
  });
});

describe("Microsoft Store", () => {
  it("asks the Store and nobody else, and opens it; nothing is downloaded here", async () => {
    const { f, project } = await startDesktop("store", true);
    expect(fetch).not.toHaveBeenCalled();
    expect(box()?.textContent).toContain("RapidCAM 99.0.0 is available");
    press("Open the Microsoft Store");
    await settle();
    expect(f.calls).toEqual([]); // unsaved work first
    press("Save and open the Store");
    await settle();
    expect(project.did).toEqual(["save"]);
    expect(f.calls).toEqual(["open store"]);
  });
});

// --- the web --------------------------------------------------------------------

const page = (js: string, css = "index-c1.css") =>
  `<!DOCTYPE html><html><head><script type="module" crossorigin src="/assets/${js}"></script>` +
  `<link rel="stylesheet" crossorigin href="/assets/${css}"></head><body></body></html>`;
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
const serving = (html: string, status = 200) =>
  vi.fn(async () => new Response(html, { status })) as unknown as typeof fetch;

describe("is a newer build being served?", () => {
  const running = parse(page("index-a1.js"));

  it("the same files: no. A new script, or only a new stylesheet: yes", async () => {
    expect(await newerWebBuild(running, serving(page("index-a1.js")))).toBeNull();
    expect(await newerWebBuild(running, serving(page("index-b2.js")))).toContain("index-b2.js");
    expect(await newerWebBuild(running, serving(page("index-a1.js", "index-c2.css")))).toContain("index-c2.css");
  });

  it("stylesheets the running page added for itself do not count", async () => {
    const grown = parse(page("index-a1.js"));
    const link = grown.createElement("link");
    link.setAttribute("rel", "stylesheet");
    link.setAttribute("href", "/assets/someDialog-z9.css");
    grown.head.appendChild(link);
    expect(entryFiles(grown)).toHaveLength(3); // the control: it was there to be counted
    expect(await newerWebBuild(grown, serving(page("index-a1.js")))).toBeNull();
  });

  it("no telling is not a yes: offline, an error page, a sign-in page, the dev server", async () => {
    const offline = vi.fn(async () => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch;
    expect(await newerWebBuild(running, offline)).toBeNull();
    expect(await newerWebBuild(running, serving(page("index-b2.js"), 500))).toBeNull();
    expect(await newerWebBuild(running, serving("<html><body>Sign in</body></html>"))).toBeNull();
    const dev = parse('<html><head><script type="module" src="/src/main.ts"></script></head></html>');
    const asked = serving(page("index-b2.js"));
    expect(await newerWebBuild(dev, asked)).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it("asks past the browser's cache, which holds the old page", async () => {
    const f = serving(page("index-a1.js"));
    await newerWebBuild(running, f);
    expect(f).toHaveBeenCalledWith("/", { cache: "no-store" });
  });
});

describe("web: refresh is the user's click", () => {
  let reload: ReturnType<typeof vi.fn>;

  function openTab(dirty: boolean, served = page("index-b2.js")) {
    for (const el of parse(page("index-a1.js")).head.children) {
      // Attributes only: happy-dom would try to load a real script or stylesheet.
      const copy = document.createElement(el.tagName === "SCRIPT" ? "script" : "link");
      if (el.tagName === "LINK") copy.setAttribute("rel", "stylesheet");
      if (el.tagName === "SCRIPT") copy.setAttribute("type", "module");
      const name = el.tagName === "SCRIPT" ? "src" : "href";
      copy.setAttribute(name, el.getAttribute(name) ?? "");
      fakes.push(copy);
    }
    vi.stubGlobal("fetch", serving(served));
    const project = makeProject(dirty);
    stop = ui.startUpdateChecks(project);
    return project;
  }
  const fakes: Element[] = [];
  const toFront = async () => {
    window.dispatchEvent(new Event("focus"));
    await settle();
  };

  beforeEach(() => {
    fakes.length = 0;
    const real = document.querySelectorAll.bind(document);
    vi.spyOn(document, "querySelectorAll").mockImplementation(((sel: string) =>
      sel.startsWith('script[type="module"]') ? fakes : real(sel)) as typeof document.querySelectorAll);
    reload = vi.fn();
    vi.spyOn(window.location, "reload").mockImplementation(reload as () => void);
  });

  it("does not ask the server on every click back to the tab", async () => {
    openTab(false);
    await toFront();
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(WEB_CHECK_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledOnce();
    await toFront();
    await toFront();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("tells, and never reloads by itself", async () => {
    openTab(false);
    await vi.advanceTimersByTimeAsync(WEB_CHECK_INTERVAL_MS);
    expect(box()?.textContent).toContain("new version of RapidCAM");
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(reload).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".update-notice")).toHaveLength(1);
    press("Refresh");
    await settle();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("with unsaved work: asks, keeps a draft, and does not let the browser ask again", async () => {
    const project = openTab(true);
    await vi.advanceTimersByTimeAsync(WEB_CHECK_INTERVAL_MS);
    press("Refresh");
    await settle();
    expect(reload).not.toHaveBeenCalled();
    press("Refresh without saving");
    await settle();
    expect(project.did).toEqual(["draft", "allow leaving"]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("Firefox saves by downloading, so the page waits for that to start", async () => {
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    const project = openTab(true);
    await vi.advanceTimersByTimeAsync(WEB_CHECK_INTERVAL_MS);
    press("Refresh");
    await settle();
    press("Save and refresh");
    await settle();
    expect(project.did).toEqual(["save"]);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("'Later' is for that build; the next one is told about", async () => {
    openTab(false);
    await vi.advanceTimersByTimeAsync(WEB_CHECK_INTERVAL_MS);
    press("Later");
    await vi.advanceTimersByTimeAsync(WEB_CHECK_INTERVAL_MS * 3);
    expect(box()).toBeNull();
    vi.stubGlobal("fetch", serving(page("index-d4.js")));
    await vi.advanceTimersByTimeAsync(WEB_CHECK_INTERVAL_MS);
    expect(box()).not.toBeNull();
  });

  it("a part of the app that will not load is explained at once, 'Later' or not", async () => {
    openTab(false);
    window.dispatchEvent(new Event("vite:preloadError"));
    await settle();
    expect(box()?.textContent).toContain("new version of RapidCAM");
  });
});

it("the job check reads the engine the machine controller uses", () => {
  expect(serialEngine.isStreamActive()).toBe(false);
});
