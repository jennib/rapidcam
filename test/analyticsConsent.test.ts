import { beforeEach, describe, expect, test, vi } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * Usage analytics is ON by default and can be turned off; session replay stays
 * opt-in. Guards that the default-on covers analytics only, never replay, and
 * that "off" and Do Not Track both still mean nothing starts.
 *
 * Also guards the older invariant that session replay (canvas-pixel capture) is a
 * separate, opt-in-only consent: allowing usage analytics must NOT enable
 * replay, and PostHog must be initialised with recording disabled unless the
 * user explicitly opted in. Regression test for the original bug where
 * `recordCanvas` was always on under a single "Allow analytics" consent.
 */

const initMock = vi.fn();
const phMock = {
  init: initMock,
  capture: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  startSessionRecording: vi.fn(),
  stopSessionRecording: vi.fn(),
};
vi.mock("posthog-js", () => ({ default: phMock }));

function fakeLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as unknown as Storage;
}

const CONSENT = StorageKeys.analyticsConsent;
const REPLAY = StorageKeys.analyticsReplayConsent;

beforeEach(() => {
  vi.resetModules();
  initMock.mockClear();
  vi.stubGlobal("localStorage", fakeLocalStorage());
  // DNT off so init can run.
  vi.stubGlobal("navigator", { doNotTrack: "0" });
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test_key");
});

describe("analytics consent", () => {
  test("granting analytics does not enable replay by default", async () => {
    const a = await import("../src/analytics");
    await a.grantConsent();
    expect(a.getConsent()).toBe("granted");
    expect(a.getReplayConsent()).toBe("denied");
  });

  test("replay requires an explicit opt-in", async () => {
    const a = await import("../src/analytics");
    await a.grantConsent(true);
    expect(a.getConsent()).toBe("granted");
    expect(a.getReplayConsent()).toBe("granted");
  });

  test("declining clears both consents", async () => {
    const a = await import("../src/analytics");
    await a.grantConsent(true);
    await a.denyConsent();
    expect(a.getConsent()).toBe("denied");
    expect(a.getReplayConsent()).toBe("denied");
  });

  test("replay can never be granted without analytics", async () => {
    const a = await import("../src/analytics");
    await a.setConsentChoices(false, true);
    expect(a.getReplayConsent()).toBe("denied");
  });

  test("init disables session recording unless replay opted in", async () => {
    const a = await import("../src/analytics");
    localStorage.setItem(CONSENT, "granted"); // analytics only
    await a.initAnalytics();
    expect(initMock).toHaveBeenCalledTimes(1);
    expect(initMock.mock.calls[0][0]).toBe("phc_test_key");
    expect(initMock.mock.calls[0][1].disable_session_recording).toBe(true);
  });

  test("init enables session recording when replay opted in", async () => {
    const a = await import("../src/analytics");
    localStorage.setItem(CONSENT, "granted");
    localStorage.setItem(REPLAY, "granted");
    await a.initAnalytics();
    expect(initMock).toHaveBeenCalledTimes(1);
    expect(initMock.mock.calls[0][0]).toBe("phc_test_key");
    expect(initMock.mock.calls[0][1].disable_session_recording).toBe(false);
  });

  test("Do Not Track stores the choice but never initialises", async () => {
    vi.stubGlobal("navigator", { doNotTrack: "1" });
    const a = await import("../src/analytics");
    await a.grantConsent(true);
    expect(initMock).not.toHaveBeenCalled();
  });

  test("with no choice recorded, startup turns analytics on, with replay OFF", async () => {
    const a = await import("../src/analytics");
    expect(a.getConsent()).toBeNull();
    expect(a.analyticsOn()).toBe(true);
    a.startAnalytics();
    await vi.waitFor(() => expect(initMock).toHaveBeenCalledTimes(1));
    expect(initMock.mock.calls[0][1].disable_session_recording).toBe(true);
  });

  test("turned off: startup does not initialise", async () => {
    localStorage.setItem(CONSENT, "denied");
    const a = await import("../src/analytics");
    expect(a.analyticsOn()).toBe(false);
    a.startAnalytics();
    await a.initAnalytics();
    expect(initMock).not.toHaveBeenCalled();
  });

  test("Do Not Track with no choice recorded: startup does not initialise", async () => {
    vi.stubGlobal("navigator", { doNotTrack: "1" });
    const a = await import("../src/analytics");
    a.startAnalytics();
    await a.initAnalytics();
    expect(initMock).not.toHaveBeenCalled();
  });

  test("startup draws no banner", async () => {
    const a = await import("../src/analytics");
    const created = vi.fn();
    vi.stubGlobal("document", { createElement: created, getElementById: () => null, body: {} });
    a.startAnalytics();
    expect(created).not.toHaveBeenCalled();
  });

  test("missing VITE_POSTHOG_KEY skips initialization", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "");
    const a = await import("../src/analytics");
    localStorage.setItem(CONSENT, "granted");
    await a.initAnalytics();
    expect(initMock).not.toHaveBeenCalled();
  });
});
