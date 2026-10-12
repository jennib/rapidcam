// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getExamples } from "../src/io/examples";

/**
 * Opening a design from rcamhub by its `#hub=user/slug` link, now that some of
 * them are yours.
 *
 * Three answers, and they must not leak into each other:
 *   - yours, and you are signed in as its author -> the signed-in read (works for
 *     a draft, counts no download) and a link so Save writes a new version;
 *   - anyone else's, or yours while signed out    -> the public route, as before;
 *   - yours but the signed-in read fails          -> the public route (a published
 *     design still opens; a draft says so plainly, as before).
 *
 * A visitor who never signed in must not pay an extra request for a public link.
 */

let tokens: object | null = null;

vi.mock("../src/io/hubAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/io/hubAuth")>()),
  loadTokens: () => tokens,
  hubFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock("../src/ui/errorNotice", () => ({ showError: vi.fn() }));

const { consumeHubLink, forgetHubOrigin, hubOriginRef, ownedHubDesign, rememberHubOrigin, rememberOwnedDesign } =
  await import("../src/io/hubLink");

const file = getExamples()[0].file;
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const status = (code: number) => ({ ok: false, status: code, json: async () => ({}) });

let me: string | null;
let ownOpen: () => unknown;
let calls: string[];

beforeEach(() => {
  tokens = { access_token: "t" };
  me = "jenni";
  ownOpen = () =>
    ok({ username: "jenni", slug: "bracket", title: "Bracket", status: "draft", version: 3, rcam: file });
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith("/api/me")) return me ? ok({ username: me, displayName: null }) : status(401);
      if (url.includes("/api/designs/")) return ownOpen();
      if (url.endsWith("/download")) return ok({ ...file, name: "Public copy" });
      return status(404);
    }),
  );
  window.location.hash = "#hub=jenni/bracket";
  forgetHubOrigin();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const used = (needle: string) => calls.some((c) => c.includes(needle));

describe("consumeHubLink", () => {
  test("your own design, signed in as you: the signed-in read, linked, no download counted", async () => {
    const r = await consumeHubLink();
    expect(r?.owned).toEqual({
      username: "jenni",
      slug: "bracket",
      title: "Bracket",
      status: "draft",
      version: 3,
    });
    expect(used("/api/designs/bracket")).toBe(true);
    expect(used("/download"), "the public route counts a download").toBe(false);
  });

  test("someone else's design opens publicly and is NOT linked", async () => {
    window.location.hash = "#hub=maker/their-thing";
    const r = await consumeHubLink();
    expect(r?.owned).toBeUndefined();
    expect(used("/download")).toBe(true);
    expect(used("/api/designs/"), "asked the hub for a design that is not yours").toBe(false);
  });

  test("signed in as a different account than the link's author: public, not linked", async () => {
    me = "someone-else";
    const r = await consumeHubLink();
    expect(r?.owned).toBeUndefined();
    expect(used("/download")).toBe(true);
  });

  test("a visitor with no token pays no extra request for a public link", async () => {
    tokens = null;
    const r = await consumeHubLink();
    expect(r?.owned).toBeUndefined();
    expect(used("/api/me")).toBe(false);
    expect(used("/download")).toBe(true);
  });

  test("yours, but the signed-in read fails: falls back to the public route", async () => {
    ownOpen = () => status(404);
    const r = await consumeHubLink();
    expect(r?.owned).toBeUndefined();
    expect(r?.file.name).toBe("Public copy");
  });
});

describe("the linked design", () => {
  const mine = { username: "jenni", slug: "bracket", title: "Bracket", status: "draft", version: 1 };

  test("is remembered, and forgetting the hub origin forgets it too", () => {
    expect(ownedHubDesign()).toBeNull();
    rememberOwnedDesign(mine);
    rememberHubOrigin({ username: "jenni", slug: "bracket" });
    expect(ownedHubDesign()).toEqual(mine);

    forgetHubOrigin();
    expect(ownedHubDesign(), "Save would write over a design the open document is not").toBeNull();
    expect(hubOriginRef()).toBeNull();
  });

  test("an update replaces it with the newer version", () => {
    rememberOwnedDesign(mine);
    rememberOwnedDesign({ ...mine, version: 2, status: "published" });
    expect(ownedHubDesign()).toMatchObject({ version: 2, status: "published" });
  });
});
