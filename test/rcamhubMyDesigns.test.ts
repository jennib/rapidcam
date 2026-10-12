// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getExamples } from "../src/io/examples";
import {
  listMyDesigns,
  openMyDesign,
  updateMyDesign,
  type OwnedHubDesign,
} from "../src/io/rcamhub";

/**
 * Working with your OWN designs on the hub, from the app's side: list them, open
 * one (drafts included), save a new version of it.
 *
 * The cases that need telling apart are the ones that look alike from outside:
 * a hub too old to have the endpoint (405) is not an outage, a design that is
 * gone (404) is not a conflict, and a conflict (409) must never read as a
 * failure to try again — retrying a stale save can only fail the same way.
 */

const file = getExamples()[0].file;

function respond(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("listMyDesigns", () => {
  test("asks for a handful, not everything", async () => {
    fetchMock.mockResolvedValue(respond(200, { username: "jenni", designs: [] }));
    await listMyDesigns(5);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/designs\?limit=5$/);
  });

  test("maps the rows, and skips one that could not be opened or shown", async () => {
    fetchMock.mockResolvedValue(
      respond(200, {
        username: "jenni",
        designs: [
          { slug: "bracket", title: "Bracket", status: "draft", updatedAt: "2026-10-12T00:00:00Z", thumbnailSvg: "<svg/>" },
          { title: "no slug" },
          { slug: "no-title" },
          null,
          { slug: "bare", title: "Bare" },
        ],
      }),
    );
    const r = await listMyDesigns();
    expect(r.ok && r.username).toBe("jenni");
    expect(r.ok && r.designs.map((d) => d.slug)).toEqual(["bracket", "bare"]);
    // Missing optional fields get safe values rather than "undefined" on screen.
    expect(r.ok && r.designs[1]).toMatchObject({ status: "draft", updatedAt: "", thumbnailSvg: null });
  });

  test("signed out is its own answer, not an error", async () => {
    fetchMock.mockResolvedValue(respond(401, { error: "Sign in" }));
    expect(await listMyDesigns()).toEqual({ ok: false, reason: "signed-out" });
  });

  test("a hub that predates the endpoint (405, or 404) is 'unavailable', so the feature can hide", async () => {
    for (const status of [405, 404]) {
      fetchMock.mockResolvedValue(respond(status, {}));
      expect(await listMyDesigns(), String(status)).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  test("a failure, a network error and a body that is not a list are all just 'error'", async () => {
    fetchMock.mockResolvedValue(respond(500, {}));
    expect(await listMyDesigns()).toEqual({ ok: false, reason: "error" });
    fetchMock.mockRejectedValue(new TypeError("offline"));
    expect(await listMyDesigns()).toEqual({ ok: false, reason: "error" });
    fetchMock.mockResolvedValue(respond(200, { designs: "nope" }));
    expect(await listMyDesigns()).toEqual({ ok: false, reason: "error" });
  });
});

describe("openMyDesign", () => {
  const body = {
    username: "jenni",
    slug: "bracket",
    title: "Bracket",
    status: "draft",
    version: 3,
    rcam: file,
  };

  test("returns the document and the version to save back against", async () => {
    fetchMock.mockResolvedValue(respond(200, body));
    const r = await openMyDesign("bracket");
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/designs\/bracket$/);
    expect(r.ok && r.design).toEqual({
      username: "jenni",
      slug: "bracket",
      title: "Bracket",
      status: "draft",
      version: 3,
    });
    expect(r.ok && r.file.version).toBe(file.version);
  });

  test("a slug cannot escape the path", async () => {
    fetchMock.mockResolvedValue(respond(404, {}));
    await openMyDesign("../admin?x=1");
    expect(fetchMock.mock.calls[0][0]).not.toContain("../");
    expect(fetchMock.mock.calls[0][0]).toContain(encodeURIComponent("../admin?x=1"));
  });

  test("tells the three refusals apart, each with a sentence a person can read", async () => {
    fetchMock.mockResolvedValue(respond(401, {}));
    expect(await openMyDesign("x")).toMatchObject({ ok: false, reason: "signed-out" });
    fetchMock.mockResolvedValue(respond(404, {}));
    expect(await openMyDesign("x")).toMatchObject({ ok: false, reason: "not-found" });
    fetchMock.mockResolvedValue(respond(500, {}));
    const r = await openMyDesign("x");
    expect(r).toMatchObject({ ok: false, reason: "error" });
    expect(!r.ok && r.message).toContain("500");
  });

  test("a body that is not a design is an error, not a crash", async () => {
    fetchMock.mockResolvedValue(respond(200, { slug: "x", rcam: null }));
    expect(await openMyDesign("x")).toMatchObject({ ok: false, reason: "error" });
    fetchMock.mockRejectedValue(new TypeError("offline"));
    expect(await openMyDesign("x")).toMatchObject({ ok: false, reason: "error" });
  });

  test("an old or odd version number falls back to 1, never NaN or 0", async () => {
    for (const version of [undefined, 0, -2, "3", null]) {
      fetchMock.mockResolvedValue(respond(200, { ...body, version }));
      const r = await openMyDesign("bracket");
      expect(r.ok && r.design.version, String(version)).toBe(1);
    }
  });
});

describe("updateMyDesign", () => {
  const owned: OwnedHubDesign = {
    username: "jenni",
    slug: "bracket",
    title: "Bracket",
    status: "draft",
    version: 3,
  };

  const save = (extra = {}) =>
    updateMyDesign({ slug: owned.slug, file, baseVersion: owned.version, ...extra });

  test("PUTs the file and the version it was based on, and nothing the hub keeps itself", async () => {
    fetchMock.mockResolvedValue(respond(200, { version: 4, url: "https://rcamhub.com/designs/jenni/bracket" }));
    const r = await save({ status: "published", changelog: "  wider slot  " });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/designs\/bracket$/);
    expect(init.method).toBe("PUT");
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({ baseVersion: 3, status: "published", changelog: "wider slot" });
    expect(sent.rcam.version).toBe(file.version);
    // Title, licence, category and tags are edited on the hub; this call never sends them.
    for (const k of ["title", "license", "category", "tags"]) expect(sent).not.toHaveProperty(k);
    expect(r).toEqual({ ok: true, version: 4, url: "https://rcamhub.com/designs/jenni/bracket" });
  });

  test("leaves out a blank note and an unset status rather than sending empty strings", async () => {
    fetchMock.mockResolvedValue(respond(200, { version: 4, url: "u" }));
    await save({ changelog: "   " });
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent).not.toHaveProperty("changelog");
    expect(sent).not.toHaveProperty("status");
  });

  test("a conflict says which version is newer, and is not 'try again'", async () => {
    fetchMock.mockResolvedValue(respond(409, { error: "A newer version (5) was saved", latestVersion: 5 }));
    expect(await save()).toEqual({
      ok: false,
      kind: "conflict",
      latestVersion: 5,
      error: "A newer version (5) was saved",
    });
  });

  test("gone, signed out, and a refusal with details are each distinct", async () => {
    fetchMock.mockResolvedValue(respond(404, {}));
    expect(await save()).toEqual({ ok: false, kind: "gone" });
    fetchMock.mockResolvedValue(respond(401, {}));
    expect(await save()).toEqual({ ok: false, kind: "signed-out" });
    fetchMock.mockResolvedValue(respond(422, { error: "does not match", details: ["canvas.width"] }));
    expect(await save()).toEqual({
      ok: false,
      kind: "error",
      error: "does not match",
      details: ["canvas.width"],
    });
  });

  test("a network failure is an error with a plain sentence", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    const r = await save();
    expect(r).toMatchObject({ ok: false, kind: "error" });
    expect(!r.ok && r.kind === "error" && r.error).toContain("rcamhub.com");
  });

  test("a success that omits the version still succeeds, with null", async () => {
    fetchMock.mockResolvedValue(respond(200, { url: "u" }));
    expect(await save()).toEqual({ ok: true, version: null, url: "u" });
  });
});
