// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { isNewerVersion } from "../electron/version";
import {
  CHECK_INTERVAL_MS,
  dismissUpdate,
  hubLatestUrl,
  LATEST_RELEASE_API,
  lookForDesktopUpdate,
  safeDownloadUrl,
  versionToAnnounce,
} from "../src/io/updateCheck";
import { UpdateNotice } from "../src/ui/updateNotice";

/**
 * The desktop app's check for a newer version. What must hold: it never runs on
 * the web; a Store copy asks the Store and nobody else; any other asks the HUB (an
 * address we own) and only falls back to GitHub; at every start, then once a day while
 * it stays open; a failure is silent and does not use up the day; "Later" silences that version only; and the hub can't send people
 * anywhere unsafe. What the user then sees is test/updatesFlow.test.ts.
 */

type Bridge = {
  platform: string;
  appInfo?: () => Promise<{ store: boolean; update?: string }>;
  updates?: { storeVersion: () => Promise<string | null> };
};
/** The automatic check, as most of these tests want it. */
const findDesktopUpdate = async (current: string, now: number, fetchFn: typeof fetch) =>
  (await lookForDesktopUpdate(current, { now, fetchFn })).update;
function asDesktop(bridge: Bridge | null): void {
  const w = window as unknown as { rcamDesktop?: Bridge };
  if (bridge) w.rcamDesktop = bridge;
  else delete w.rcamDesktop;
}
const direct: Bridge = {
  platform: "win32",
  appInfo: async () => ({ store: false, update: "installer" }),
};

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

  test("a Microsoft Store copy: asks the Store, never the hub or GitHub, whose version is ahead", async () => {
    const storeVersion = vi.fn(async () => "2.0.2");
    asDesktop({
      platform: "win32",
      appInfo: async () => ({ store: true, update: "store" }),
      updates: { storeVersion },
    });
    const f = net({ hub: { body: { version: "9.9.9" } }, github: { tag: "v9.9.9" } });
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toMatchObject({ version: "2.0.2", method: "store" });
    expect(await findDesktopUpdate("2.0.1", NOW + 60_000, f)).toMatchObject({ version: "2.0.2" });
    expect(storeVersion).toHaveBeenCalledTimes(1); // once a day, like the others
    expect(f).not.toHaveBeenCalled();
  });

  test("a Store that cannot be reached is not answered from anywhere else", async () => {
    for (const storeVersion of [async () => null, async () => Promise.reject(new Error("offline"))]) {
      localStorage.clear();
      asDesktop({
        platform: "win32",
        appInfo: async () => ({ store: true, update: "store" }),
        updates: { storeVersion },
      });
      const f = net({ hub: { body: { version: "9.9.9" } }, github: { tag: "v9.9.9" } });
      expect(await lookForDesktopUpdate("2.0.1", { now: NOW, fetchFn: f })).toEqual({
        update: null,
        reached: false,
      });
      expect(f).not.toHaveBeenCalled();
    }
  });

  test("asked for by the user: looks now, and mentions a version they said Later to", async () => {
    asDesktop(direct);
    const f = net({ hub: { body: { version: "2.0.2" } } });
    await findDesktopUpdate("2.0.1", NOW, f);
    dismissUpdate("2.0.2");
    expect(await findDesktopUpdate("2.0.1", NOW + 1000, f)).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
    const asked = await lookForDesktopUpdate("2.0.1", { now: NOW + 1000, fetchFn: f, asked: true });
    expect(asked).toMatchObject({ reached: true, update: { version: "2.0.2" } });
    expect(f).toHaveBeenCalledTimes(2);
  });

  test("'Later' pressed while a check is running is not undone by it", async () => {
    asDesktop(direct);
    const f = vi.fn(async () => {
      dismissUpdate("2.0.2");
      return new Response(JSON.stringify({ version: "2.0.2" }));
    }) as unknown as typeof fetch;
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toBeNull();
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
      method: "installer",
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

  test("left open, asks at most once a day, but keeps announcing what it learned", async () => {
    asDesktop({ platform: "darwin", appInfo: async () => ({ store: false }) });
    const f = net({ hub: { body: { version: "2.0.2", url: DOWNLOAD, message: null } } });
    await findDesktopUpdate("2.0.1", NOW, f);
    expect((await findDesktopUpdate("2.0.1", NOW + 60_000, f))?.version).toBe("2.0.2");
    expect(f).toHaveBeenCalledTimes(1);
    await findDesktopUpdate("2.0.1", NOW + CHECK_INTERVAL_MS, f);
    expect(f).toHaveBeenCalledTimes(2);
  });

  test("a start asks again, however recent the last check: a release since then is announced", async () => {
    asDesktop(direct);
    await findDesktopUpdate("3.0.0", NOW, net({ hub: { body: { version: "3.0.0" } } }));
    const f = net({ hub: { body: { version: "3.1.0" } } });
    const later = NOW + 60 * 60 * 1000;
    expect(await findDesktopUpdate("3.0.0", later, f)).toBeNull(); // left open: not due yet
    expect(f).not.toHaveBeenCalled();
    const { update } = await lookForDesktopUpdate("3.0.0", { now: later, fetchFn: f, starting: true });
    expect(update?.version).toBe("3.1.0");
  });

  test("a start does not bring back a version they said Later to", async () => {
    asDesktop(direct);
    dismissUpdate("2.0.2");
    const f = net({ hub: { body: { version: "2.0.2" } } });
    expect((await lookForDesktopUpdate("2.0.1", { now: NOW, fetchFn: f, starting: true })).update).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
  });

  test("a check that reached nobody does not use up the day, and keeps what was known", async () => {
    asDesktop(direct);
    await findDesktopUpdate("2.0.1", NOW, net({ hub: { body: { version: "2.0.2" } } }));
    const offline = { now: NOW + 1000, fetchFn: net({}), starting: true };
    expect(await lookForDesktopUpdate("2.0.1", offline)).toMatchObject({
      reached: false,
      update: { version: "2.0.2" },
    });
    const back = net({ hub: { body: { version: "2.0.3" } } });
    expect((await findDesktopUpdate("2.0.1", NOW + 2000, back))?.version).toBe("2.0.3");
  });

  test("a clock set back does not put the next check off", async () => {
    asDesktop(direct);
    await findDesktopUpdate("2.0.1", NOW, net({ hub: { body: { version: "2.0.1" } } }));
    const f = net({ hub: { body: { version: "2.0.2" } } });
    expect((await findDesktopUpdate("2.0.1", NOW - CHECK_INTERVAL_MS * 30, f))?.version).toBe("2.0.2");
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

test("a server's words in the notice are shown as text, never parsed as markup", () => {
  const notice = new UpdateNotice();
  notice.show({ title: "RapidCAM 2.0.2", detail: "<b>Fixes USB</b>" });
  const box = document.querySelector(".update-notice");
  expect(box?.querySelector(".update-notice-message")?.textContent).toBe("<b>Fixes USB</b>");
  expect(box?.querySelector("b")).toBeNull();
  notice.close();
  expect(document.querySelector(".update-notice")).toBeNull();
});
