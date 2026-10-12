// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { HUB_AUTH_CHANGED } from "../src/io/hubAuth";
import { setLocaleSetting } from "../src/i18n";

/**
 * The hub pill says who you are signed in as — and costs a signed-out visitor
 * nothing: no token, no request.
 */

const state = {
  tokens: false,
  identity: vi.fn<() => Promise<{ username: string | null; displayName: string | null } | null>>(),
};

vi.mock("../src/io/hubAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/io/hubAuth")>()),
  loadTokens: () => (state.tokens ? { accessToken: "a", refreshToken: "r", expiresAt: 0 } : null),
}));
vi.mock("../src/io/rcamhub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/io/rcamhub")>()),
  hubIdentity: () => state.identity(),
}));

const { createHubPill, relabelHubPill } = await import("../src/ui/hubPill");

const user = (a: HTMLElement) => a.querySelector<HTMLElement>(".hub-link-user")!;
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  document.body.innerHTML = "";
  setLocaleSetting("en");
  state.tokens = false;
  state.identity = vi.fn(async () => ({ username: "jenni", displayName: null }));
});
afterEach(() => vi.restoreAllMocks());

describe("the hub pill's signed-in name", () => {
  test("signed out: nothing shown, nothing asked", async () => {
    const a = createHubPill();
    await settle();
    expect(user(a).hidden).toBe(true);
    expect(state.identity).not.toHaveBeenCalled();
    expect(a.title).not.toContain("Signed in");
  });

  test("signed in: the hub is asked once who that is, and the answer is shown and read out", async () => {
    state.tokens = true;
    const a = createHubPill();
    await vi.waitFor(() => expect(user(a).hidden).toBe(false));
    expect(user(a).textContent).toBe("jenni");
    expect(state.identity).toHaveBeenCalledTimes(1);
    expect(a.title).toContain("Signed in as jenni.");
    expect(a.getAttribute("aria-label")).toContain("Signed in as jenni.");
  });

  test("it follows signing in and out", async () => {
    document.body.appendChild(createHubPill());
    const a = document.querySelector<HTMLAnchorElement>(".hub-link")!;
    expect(user(a).hidden).toBe(true);

    state.tokens = true;
    window.dispatchEvent(new Event(HUB_AUTH_CHANGED));
    await vi.waitFor(() => expect(user(a).textContent).toBe("jenni"));

    state.tokens = false;
    window.dispatchEvent(new Event(HUB_AUTH_CHANGED));
    await vi.waitFor(() => expect(user(a).hidden).toBe(true));
    expect(a.title).not.toContain("Signed in");
    expect(a.dataset.user).toBeUndefined();
  });

  test("a slow answer that arrives after you signed out cannot put a name back", async () => {
    let reply: (v: { username: string; displayName: null }) => void = () => {};
    state.tokens = true;
    state.identity = vi.fn(() => new Promise((r) => (reply = r)) as ReturnType<typeof state.identity>);
    const a = createHubPill();
    state.tokens = false;
    reply({ username: "jenni", displayName: null });
    await settle();
    expect(user(a).hidden).toBe(true);
  });

  test("an element that has left the page stops listening", async () => {
    const a = createHubPill();
    document.body.appendChild(a);
    state.tokens = true;
    window.dispatchEvent(new Event(HUB_AUTH_CHANGED)); // seen on the page: refreshes
    await vi.waitFor(() => expect(user(a).textContent).toBe("jenni"));
    const calls = state.identity.mock.calls.length;

    a.remove();
    window.dispatchEvent(new Event(HUB_AUTH_CHANGED));
    window.dispatchEvent(new Event(HUB_AUTH_CHANGED));
    await settle();
    expect(state.identity.mock.calls.length).toBe(calls);
  });

  test("the name survives a change of language", async () => {
    state.tokens = true;
    const a = createHubPill();
    await vi.waitFor(() => expect(user(a).hidden).toBe(false));
    setLocaleSetting("fr");
    relabelHubPill(a);
    expect(a.title).toContain("Connecté en tant que jenni");
  });

  test("a hub that does not recognise the token shows no name", async () => {
    state.tokens = true;
    state.identity = vi.fn(async () => null);
    const a = createHubPill();
    await settle();
    expect(user(a).hidden).toBe(true);
  });
});
