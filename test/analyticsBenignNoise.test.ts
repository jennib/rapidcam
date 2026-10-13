// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * The most frequent "exception" in 30 days of production analytics was
 * `ResizeObserver loop completed with undelivered notifications.`, 8 events from
 * 3 people. It is not an error: the browser fires it when a ResizeObserver
 * callback changes layout in the same frame, and the app has several (the canvas,
 * the tool palette, the 3D preview). PostHog's own exception autocapture reports
 * it as unhandled, so the flight recorder's top entry was noise, and a real bug
 * would sit under it looking like one more of the same.
 *
 * Dropped in `before_send`, which sees every event, including those PostHog's
 * autocapture makes and our own `captureError` does not.
 */

const phMock = {
  init: vi.fn(),
  capture: vi.fn(),
  captureException: vi.fn(),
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

const exception = (value: string) => ({
  event: "$exception",
  properties: { $exception_list: [{ type: "Error", value }] },
});

beforeEach(() => {
  vi.resetModules();
  phMock.init.mockClear();
  vi.stubGlobal("localStorage", fakeLocalStorage());
  vi.stubGlobal("navigator", { doNotTrack: "0", maxTouchPoints: 0 });
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test_key");
});

describe("benign browser noise", () => {
  test("drops both spellings of the ResizeObserver notice", async () => {
    const { dropBenignBrowserNoise } = await import("../src/analytics");
    expect(
      dropBenignBrowserNoise(
        exception("ResizeObserver loop completed with undelivered notifications.") as never,
      ),
    ).toBeNull();
    expect(
      dropBenignBrowserNoise(exception("ResizeObserver loop limit exceeded") as never),
    ).toBeNull();
  });

  // Positive controls: the filter must not swallow what it is not about.
  test("keeps a real exception", async () => {
    const { dropBenignBrowserNoise } = await import("../src/analytics");
    const real = exception("Cannot read properties of undefined (reading 'x')");
    expect(dropBenignBrowserNoise(real as never)).toBe(real);
  });

  test("keeps an exception that merely mentions ResizeObserver", async () => {
    const { dropBenignBrowserNoise } = await import("../src/analytics");
    const real = exception("TypeError: ResizeObserver is not a constructor");
    expect(dropBenignBrowserNoise(real as never)).toBe(real);
  });

  test("keeps a different error that wraps the notice's text — only the notice itself is noise", async () => {
    const { dropBenignBrowserNoise } = await import("../src/analytics");
    const wrapped = exception("render failed: ResizeObserver loop limit exceeded");
    expect(dropBenignBrowserNoise(wrapped as never)).toBe(wrapped);
  });

  test("keeps events that are not exceptions", async () => {
    const { dropBenignBrowserNoise } = await import("../src/analytics");
    const pageview = { event: "$pageview", properties: {} };
    expect(dropBenignBrowserNoise(pageview as never)).toBe(pageview);
    expect(dropBenignBrowserNoise(null)).toBeNull();
  });

  test("is wired into posthog.init, where PostHog's own autocapture goes through it", async () => {
    const a = await import("../src/analytics");
    localStorage.setItem(StorageKeys.analyticsConsent, "granted");
    await a.initAnalytics();
    expect(phMock.init).toHaveBeenCalledTimes(1);
    const config = phMock.init.mock.calls[0][1];
    expect(config.before_send).toBe(a.dropBenignBrowserNoise);
  });
});
