// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CHECK_INTERVAL_MS,
  findDesktopUpdate,
  isNewerVersion,
  LATEST_RELEASE_API,
  versionToAnnounce,
} from "../src/io/updateCheck";
import { showUpdateNotice } from "../src/ui/updateNotice";

/**
 * The desktop app's "a newer version is available" notice. What must hold:
 * it never runs on the web or in the Store build, it asks GitHub at most once
 * a day, it's silent on any failure, and "Later" silences that version only.
 */

type Bridge = { platform: string; appInfo?: () => Promise<{ store: boolean }> };
function asDesktop(bridge: Bridge | null): void {
  const w = window as unknown as { rcamDesktop?: Bridge };
  if (bridge) w.rcamDesktop = bridge;
  else delete w.rcamDesktop;
}

function github(tag: string | null, ok = true) {
  return vi.fn(async (_url: string) =>
    ok
      ? new Response(JSON.stringify(tag === null ? {} : { tag_name: tag }), { status: 200 })
      : new Response("rate limited", { status: 403 }),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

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
  test("equal or older is never newer", () => {
    expect(isNewerVersion("2.0.1", "2.0.1")).toBe(false);
    expect(isNewerVersion("2.0.0", "2.0.1")).toBe(false);
    expect(isNewerVersion("2.0", "2.0.0")).toBe(false);
  });
  test("a malformed tag never nags", () => {
    expect(isNewerVersion("latest", "2.0.1")).toBe(false);
    expect(isNewerVersion("3.0.0-beta", "2.0.1")).toBe(false);
  });
});

test("versionToAnnounce: a dismissed version stays quiet; a newer one does not", () => {
  expect(versionToAnnounce("2.0.1", "2.0.2", undefined)).toBe("2.0.2");
  expect(versionToAnnounce("2.0.1", "2.0.2", "2.0.2")).toBeNull();
  expect(versionToAnnounce("2.0.1", "2.0.3", "2.0.2")).toBe("2.0.3");
  expect(versionToAnnounce("2.0.2", "2.0.2", undefined)).toBeNull();
});

describe("findDesktopUpdate", () => {
  test("on the web: never asks GitHub", async () => {
    const f = github("v9.9.9");
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  test("in the Microsoft Store build: never asks — the Store updates it", async () => {
    asDesktop({ platform: "win32", appInfo: async () => ({ store: true }) });
    const f = github("v9.9.9");
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  test("a direct download: finds the newer release (the control for the two above)", async () => {
    asDesktop({ platform: "win32", appInfo: async () => ({ store: false }) });
    const f = github("v2.0.2");
    expect(await findDesktopUpdate("2.0.1", NOW, f)).toBe("2.0.2");
    expect(f).toHaveBeenCalledWith(LATEST_RELEASE_API, expect.anything());
  });

  test("asks GitHub at most once a day, but keeps announcing what it learned", async () => {
    asDesktop({ platform: "darwin", appInfo: async () => ({ store: false }) });
    const f = github("v2.0.2");
    await findDesktopUpdate("2.0.1", NOW, f);
    expect(await findDesktopUpdate("2.0.1", NOW + 60_000, f)).toBe("2.0.2");
    expect(f).toHaveBeenCalledTimes(1);
    await findDesktopUpdate("2.0.1", NOW + CHECK_INTERVAL_MS, f);
    expect(f).toHaveBeenCalledTimes(2);
  });

  test("an older shell without appInfo still checks (it can't be the Store build)", async () => {
    asDesktop({ platform: "linux" });
    expect(await findDesktopUpdate("2.0.1", NOW, github("v2.0.2"))).toBe("2.0.2");
  });

  test("offline, rate-limited or a strange reply: silent, never throws", async () => {
    asDesktop({ platform: "win32", appInfo: async () => ({ store: false }) });
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(findDesktopUpdate("2.0.1", NOW, offline)).resolves.toBeNull();
    localStorage.clear();
    await expect(findDesktopUpdate("2.0.1", NOW, github("x", false))).resolves.toBeNull();
    localStorage.clear();
    await expect(findDesktopUpdate("2.0.1", NOW, github(null))).resolves.toBeNull();
  });
});

describe("the notice", () => {
  test("says which version, links to the download page, and 'Later' silences that version", async () => {
    asDesktop({ platform: "win32", appInfo: async () => ({ store: false }) });
    const f = github("v2.0.2");
    const v = await findDesktopUpdate("2.0.1", NOW, f);
    expect(v).toBe("2.0.2");
    showUpdateNotice(v as string);

    const box = document.querySelector(".update-notice");
    expect(box?.getAttribute("role")).toBe("status"); // news, not an alert
    expect(box?.textContent).toContain("RapidCAM 2.0.2 is available");
    expect(box?.querySelector<HTMLAnchorElement>("a")?.href).toBe("https://rcamhub.com/download");

    box?.querySelector<HTMLButtonElement>(".update-notice-later")?.click();
    expect(document.querySelector(".update-notice")).toBeNull();
    expect(await findDesktopUpdate("2.0.1", NOW + 1000, f)).toBeNull();
  });
});
