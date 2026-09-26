// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CHECK_INTERVAL_MS,
  findDesktopUpdate,
  hubLatestUrl,
  isNewerVersion,
  LATEST_RELEASE_API,
  safeDownloadUrl,
  versionToAnnounce,
} from "../src/io/updateCheck";
import { showUpdateNotice } from "../src/ui/updateNotice";

/**
 * The desktop app's "a newer version is available" notice. What must hold:
 * it never runs on the web or in the Store build; it asks the HUB (an address
 * we own) and only falls back to GitHub; at most once a day; silent on any
 * failure; "Later" silences that version only; and the hub can't send people
 * anywhere unsafe.
 */

type Bridge = { platform: string; appInfo?: () => Promise<{ store: boolean }> };
function asDesktop(bridge: Bridge | null): void {
  const w = window as unknown as { rcamDesktop?: Bridge };
  if (bridge) w.rcamDesktop = bridge;
  else delete w.rcamDesktop;
}
const direct: Bridge = { platform: "win32", appInfo: async () => ({ store: false }) };

const HUB = "https://rcamhub.com/api/desktop/latest";
const DOWNLOAD = "https://rcamhub.com/download";

/** A fake network: the hub and GitHub answer separately; `null` = unreachable. */
function net(opts: {
  hub?: { status?: number; body?: unknown } | null;
  github?: { status?: number; tag?: string } | null;
}) {
  return vi.fn(async (url: string) => {
    if (url.startsWith(HUB)) {
      if (opts.hub === null || opts.hub === undefined) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(opts.hub.body ?? {}), { status: opts.hub.status ?? 200 });
    }
    if (url === LATEST_RELEASE_API) {
      if (opts.github === null || opts.github === undefined) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ tag_name: opts.github.tag }), {
        status: opts.github.status ?? 200,
      });
    }
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}
const calls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => String(c[0]));

const NOW = 1_800_000_000_000;

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
});
afterEach(() => asDesktop(null));

describe("isNewerVersion", () => {
  test("numeric by part, not by string", () => {
    expect(isNewerVersion("2.0.10", "2.0.9")).toBe(true);
    expect(isNewerVersion("2.1.0", "2.0.99")).toBe(true);
    expect(isNewerVersion("v2.0.1", "2.0.0")).toBe(true);
  });
  test("equal or older is never newer; a malformed tag never nags", () => {
    expect(isNewerVersion("2.0.1", "2.0.1")).toBe(false);
    expect(isNewerVersion("2.0.0", "2.0.1")).toBe(false);
    expect(isNewerVersion("latest", "2.0.1")).toBe(false);
    expect(isNewerVersion("3.0.0-beta", "2.0.1")).toBe(false);
  });
});

test("versionToAnnounce: a dismissed version stays quiet; a newer one does not", () => {
  expect(versionToAnnounce("2.0.1", "2.0.2", undefined)).toBe("2.0.2");
  expect(versionToAnnounce("2.0.1", "2.0.2", "2.0.2")).toBeNull();
  expect(versionToAnnounce("2.0.1", "2.0.3", "2.0.2")).toBe("2.0.3");
});

test("safeDownloadUrl only accepts https on our own domains", () => {
  expect(safeDownloadUrl("https://rcamhub.com/download?x=1")).toBe("https://rcamhub.com/download?x=1");
  expect(safeDownloadUrl("https://github.com/jennib/rapidcam-releases/releases")).toMatch(/^https:\/\/github\.com/);
  expect(safeDownloadUrl("https://www.rapidcam.app/get")).toMatch(/^https:\/\/www\.rapidcam\.app/);
  for (const bad of [
    "http://rcamhub.com/download",
    "https://rcamhub.com.evil.example/",
    "https://evil.example/rcamhub.com",
    "javascript:alert(1)",
    "not a url",
    42,
  ]) {
    expect(safeDownloadUrl(bad), String(bad)).toBe(DOWNLOAD);
  }
});

describe("findDesktopUpdate", () => {
  test("on the web: asks nobody", async () => {
    const f = net({ hub: { body: { version: "9.9.9" } } });
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  test("in the Microsoft Store build: asks nobody — the Store updates it", async () => {
    asDesktop({ platform: "win32", appInfo: async () => ({ store: true }) });
    const f = net({ hub: { body: { version: "9.9.9" } } });
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  test("asks the HUB, sending its version and platform, and never GitHub when the hub answers", async () => {
    asDesktop(direct);
    const f = net({
      hub: { body: { version: "2.0.2", url: DOWNLOAD, message: "Fixes USB on GRBL boards." } },
      github: { tag: "v9.9.9" },
    });
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toEqual({
      version: "2.0.2",
      url: DOWNLOAD,
      message: "Fixes USB on GRBL boards.",
    });
    expect(calls(f)).toEqual([hubLatestUrl("2.0.1", "win32")]);
    expect(calls(f)[0]).toBe(`${HUB}?v=2.0.1&platform=win32`);
  });

  test("the hub saying version:null (DESKTOP_UPDATE_OFF) silences it — no GitHub fallback", async () => {
    asDesktop(direct);
    const f = net({ hub: { body: { version: null, url: DOWNLOAD, message: null } }, github: { tag: "v9.9.9" } });
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toBeNull();
    expect(calls(f)).toEqual([hubLatestUrl("2.0.1", "win32")]);
  });

  test("hub unreachable, erroring, or not deployed (404): falls back to GitHub", async () => {
    for (const hub of [null, { status: 500 }, { status: 404 }, { body: { version: 7 } }]) {
      localStorage.clear();
      asDesktop(direct);
      const f = net({ hub, github: { tag: "v2.0.2" } });
      const u = await findDesktopUpdate("2.0.1", NOW, f);
      expect(u?.version, JSON.stringify(hub)).toBe("2.0.2");
      expect(u?.url).toBe(DOWNLOAD);
      expect(calls(f)).toContain(LATEST_RELEASE_API);
    }
  });

  test("an unsafe link from the hub is replaced by the download page", async () => {
    asDesktop(direct);
    const f = net({ hub: { body: { version: "2.0.2", url: "https://evil.example/app.exe" } } });
    expect((await findDesktopUpdate("2.0.1", NOW, f))?.url).toBe(DOWNLOAD);
  });

  test("asks at most once a day, but keeps announcing what it learned", async () => {
    asDesktop({ platform: "darwin", appInfo: async () => ({ store: false }) });
    const f = net({ hub: { body: { version: "2.0.2", url: DOWNLOAD, message: null } } });
    await findDesktopUpdate("2.0.1", NOW, f);
    expect((await findDesktopUpdate("2.0.1", NOW + 60_000, f))?.version).toBe("2.0.2");
    expect(f).toHaveBeenCalledTimes(1);
    await findDesktopUpdate("2.0.1", NOW + CHECK_INTERVAL_MS, f);
    expect(f).toHaveBeenCalledTimes(2);
  });

  test("an older shell without appInfo still checks (it can't be the Store build)", async () => {
    asDesktop({ platform: "linux" });
    const f = net({ hub: { body: { version: "2.0.2" } } });
    expect((await findDesktopUpdate("2.0.1", NOW, f))?.version).toBe("2.0.2");
  });

  test("both unreachable: silent, never throws", async () => {
    asDesktop(direct);
    await expect(findDesktopUpdate("2.0.1", NOW, net({}))).resolves.toBeNull();
  });
});

describe("the notice", () => {
  test("shows the version and the hub's line, links where told, and 'Later' silences that version", async () => {
    asDesktop(direct);
    const f = net({
      hub: { body: { version: "2.0.2", url: DOWNLOAD, message: "<b>Fixes USB</b>" } },
    });
    const u = await findDesktopUpdate("2.0.1", NOW, f);
    expect(u).not.toBeNull();
    showUpdateNotice(u!);

    const box = document.querySelector(".update-notice");
    expect(box?.getAttribute("role")).toBe("status"); // news, not an alert
    expect(box?.textContent).toContain("RapidCAM 2.0.2 is available");
    // Server text is shown as TEXT, never parsed as markup.
    expect(box?.querySelector(".update-notice-message")?.textContent).toBe("<b>Fixes USB</b>");
    expect(box?.querySelector("b")).toBeNull();
    expect(box?.querySelector<HTMLAnchorElement>("a")?.href).toBe(DOWNLOAD);

    box?.querySelector<HTMLButtonElement>(".update-notice-later")?.click();
    expect(document.querySelector(".update-notice")).toBeNull();
    expect(await findDesktopUpdate("2.0.1", NOW + 1000, f)).toBeNull();
  });
});
