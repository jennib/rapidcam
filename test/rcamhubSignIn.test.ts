// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { signInToHub } from "../src/io/rcamhub";

/**
 * Signing in to rcamhub from inside the app.
 *
 * Two things here are easy to break without noticing, and neither shows up as a
 * type error or in a hand test on the machine that wrote the code.
 *
 * The first is the popup blocker. `window.open` only works while the browser
 * still considers itself inside the click that triggered it, so a single `await`
 * placed above it turns the feature off — silently, and only in some browsers.
 * The test for that asserts on *when* the call happens, not that it happens.
 *
 * The second is the window being closed by hand. Signing in and then closing the
 * window yourself is ordinary, and reading that as "cancelled" would leave
 * somebody signed in, looking at a dialog telling them they are not.
 */

/** A fake popup whose `closed` we control, standing in for the real window. */
function fakePopup() {
  return { closed: false, close: vi.fn(function (this: { closed: boolean }) { this.closed = true; }) };
}

/** `/api/me` answers signed-out until `identity` is set, then answers with it. */
function stubHub() {
  const state: { identity: { username: string; displayName: string | null } | null } = {
    identity: null,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      state.identity
        ? { ok: true, json: async () => state.identity }
        : { ok: false, json: async () => ({}) },
    ),
  );
  return state;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signInToHub", () => {
  test("opens the window before it awaits anything, or a blocker eats it", () => {
    stubHub();
    const open = vi.fn((_url?: string | URL) => fakePopup());
    vi.stubGlobal("open", open);

    // Deliberately NOT awaited. By the time the call returns control, the popup
    // must already exist: everything after the first `await` happens in a later
    // task, by which point the user gesture is spent.
    void signInToHub();

    expect(open, "window.open must be called synchronously from the click").toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toBe("https://rcamhub.com/login");
  });

  test("reports a blocked popup as its own case, not as a failure to sign in", async () => {
    stubHub();
    vi.stubGlobal("open", vi.fn(() => null));

    await expect(signInToHub()).resolves.toEqual({ ok: false, reason: "blocked" });
  });

  test("resolves with the identity once the hub says who they are, and closes the window", async () => {
    const hub = stubHub();
    const popup = fakePopup();
    vi.stubGlobal("open", vi.fn(() => popup));

    const pending = signInToHub();

    // One poll while still signed out: nothing should have been decided.
    await vi.advanceTimersByTimeAsync(1500);
    expect(popup.close).not.toHaveBeenCalled();

    hub.identity = { username: "jennib", displayName: "Jenni" };
    await vi.advanceTimersByTimeAsync(1500);

    await expect(pending).resolves.toEqual({
      ok: true,
      identity: { username: "jennib", displayName: "Jenni" },
    });
    expect(popup.close, "the window has done its job").toHaveBeenCalled();
  });

  test("treats a window closed without signing in as cancelled", async () => {
    stubHub();
    const popup = fakePopup();
    vi.stubGlobal("open", vi.fn(() => popup));

    const pending = signInToHub();
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(1500);

    await expect(pending).resolves.toEqual({ ok: false, reason: "cancelled" });
  });

  test("still succeeds when they sign in and close the window themselves", async () => {
    const hub = stubHub();
    const popup = fakePopup();
    vi.stubGlobal("open", vi.fn(() => popup));

    const pending = signInToHub();

    // Both at once, which is what actually happens: the session exists and the
    // window is gone by the time the next poll looks.
    hub.identity = { username: "jennib", displayName: null };
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(1500);

    await expect(pending).resolves.toEqual({
      ok: true,
      identity: { username: "jennib", displayName: null },
    });
  });

  test("gives up rather than polling a window nobody is using", async () => {
    stubHub();
    const popup = fakePopup();
    vi.stubGlobal("open", vi.fn(() => popup));

    const pending = signInToHub();
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1500);

    await expect(pending).resolves.toEqual({ ok: false, reason: "timeout" });
    expect(popup.close).toHaveBeenCalled();
  });
});
