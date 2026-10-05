// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { signInToHub } from "../src/io/rcamhub";

/**
 * Signing in to rcamhub from inside the app — OAuth through a popup
 * (src/io/hubAuth.ts). These guard what a user feels rather than the protocol
 * (hubAuth.test.ts has that), and each is easy to break without noticing: none
 * shows up as a type error, or in a hand test on the machine that wrote it.
 *
 * The popup blocker. `window.open` only works while the browser still considers
 * itself inside the click, so a single `await` placed above it turns the feature
 * off — silently, and only in some browsers. The test asserts on WHEN.
 *
 * The window closing itself. The redirect page relays the code and closes at
 * once, so "the window is gone" and "the answer arrived" land together. Reading
 * that as cancelled would leave somebody signed in, looking at a dialog telling
 * them they are not.
 *
 * These replaced the tests for the old cookie popup, which polled /api/me until
 * the `.rcamhub.com` cookie appeared — a design that cannot work once the app
 * leaves rcamhub.com. Same guarantees, new mechanism.
 */

interface FakePopup {
  closed: boolean;
  location: { href: string };
  close: ReturnType<typeof vi.fn>;
}

function fakePopup(): FakePopup {
  const p: FakePopup = {
    closed: false,
    location: { href: "" },
    close: vi.fn(() => {
      p.closed = true;
    }),
  };
  return p;
}

/** The token endpoint issues tokens; /api/me answers with `identity`. */
function stubServers(identity: { username: string; displayName: string | null } | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/auth/v1/oauth/token")) {
        return new Response(
          JSON.stringify({ access_token: "A", refresh_token: "R", expires_in: 3600 }),
          { status: 200 },
        );
      }
      return identity
        ? new Response(JSON.stringify(identity), { status: 200 })
        : new Response(null, { status: 401 });
    }),
  );
}

/**
 * Wait (on the real clock) until the popup has been pointed at the authorize URL.
 *
 * Bounded by TIME, not by a count of turns. The URL is set after the PKCE
 * challenge, and `crypto.subtle.digest` resolves on a worker thread — under a
 * loaded CI runner 500 setImmediate turns ran out first (main, 239c839), and
 * `new URL("")` threw "Invalid URL", a message that points nowhere near the
 * cause. Now a slow digest is waited for, and a digest that never lands says so.
 */
async function authorizeState(popup: FakePopup): Promise<string> {
  const deadline = Date.now() + 10_000; // well under the 30s testTimeout
  while (!popup.location.href && Date.now() < deadline) {
    await new Promise((r) => setImmediate(r));
  }
  if (!popup.location.href) {
    throw new Error("the sign-in popup was never pointed at the authorize URL (10s)");
  }
  return new URL(popup.location.href).searchParams.get("state") ?? "";
}

/** What the redirect page does: relay the query to the opener. */
function relay(search: string) {
  const ch = new BroadcastChannel("rapidcam-oauth");
  ch.postMessage({ search });
  ch.close();
}

beforeEach(() => {
  localStorage.clear();
  // Sign-in is only offered on an origin registered with the OAuth client (hubAuth.ts).
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(
    "https://rapidcam.app/",
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signInToHub", () => {
  test("opens the window before it awaits anything, or a blocker eats it", () => {
    stubServers(null);
    const open = vi.fn((..._a: unknown[]) => fakePopup());
    vi.stubGlobal("open", open);

    // Deliberately NOT awaited. By the time the call returns control, the popup
    // must already exist: everything after the first `await` happens in a later
    // task, by which point the user gesture is spent.
    void signInToHub();

    expect(open, "window.open must be called synchronously from the click").toHaveBeenCalledTimes(
      1,
    );
    // Blank first, pointed at the authorize URL once the PKCE challenge is
    // ready; the NAME is how the desktop shell recognises and allows it.
    expect(open.mock.calls[0][0]).toBe("about:blank");
    expect(open.mock.calls[0][1]).toBe("rapidcam-signin");
  });

  test("reports a blocked popup as its own case, not as a failure to sign in", async () => {
    stubServers(null);
    vi.stubGlobal(
      "open",
      vi.fn(() => null),
    );
    await expect(signInToHub()).resolves.toEqual({ ok: false, reason: "blocked" });
  });

  test("resolves with the identity once the code comes back, and closes the window", async () => {
    stubServers({ username: "jennib", displayName: "Jenni" });
    const popup = fakePopup();
    vi.stubGlobal(
      "open",
      vi.fn(() => popup),
    );

    const pending = signInToHub();
    relay(`?code=c1&state=${await authorizeState(popup)}`);

    await expect(pending).resolves.toEqual({
      ok: true,
      identity: { username: "jennib", displayName: "Jenni" },
    });
    expect(popup.close, "the window has done its job").toHaveBeenCalled();
  });

  test("treats a window closed without an answer as cancelled", async () => {
    stubServers(null);
    const popup = fakePopup();
    vi.stubGlobal(
      "open",
      vi.fn(() => popup),
    );

    const pending = signInToHub();
    await authorizeState(popup);
    popup.closed = true;

    await expect(pending).resolves.toEqual({ ok: false, reason: "cancelled" });
  });

  test("still succeeds when the answer and the window closing arrive together", async () => {
    stubServers({ username: "jennib", displayName: null });
    const popup = fakePopup();
    vi.stubGlobal(
      "open",
      vi.fn(() => popup),
    );

    // Fake timers so the ORDER can be forced: the closed window is noticed
    // first, and the answer lands a moment later — the case the grace period
    // after "closed" exists for. Without it this reads as cancelled.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const pending = signInToHub();
    const state = await authorizeState(popup);
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(500); // the closed-check has now seen it
    relay(`?code=c1&state=${state}`);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); // delivery
    await vi.advanceTimersByTimeAsync(1000);

    await expect(pending).resolves.toEqual({
      ok: true,
      identity: { username: "jennib", displayName: null },
    });
  });

  test("gives up rather than waiting on a window nobody is using", async () => {
    stubServers(null);
    const popup = fakePopup();
    vi.stubGlobal(
      "open",
      vi.fn(() => popup),
    );
    // Only the timers: the crypto and the channel keep running on the real clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });

    const pending = signInToHub();
    await authorizeState(popup);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1500);

    await expect(pending).resolves.toEqual({ ok: false, reason: "timeout" });
    expect(popup.close).toHaveBeenCalled();
  });
});
