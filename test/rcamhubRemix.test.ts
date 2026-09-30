// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hubVocabularies, saveToHub } from "../src/io/rcamhub";
import type { RcamFile } from "../src/io/fileio";

/**
 * Remixing, from the app's side.
 *
 * The app does not decide any of this. It asks the hub which licences a remix
 * of a given design may carry, and it sends a REFERENCE rather than an id or a
 * licence judgement. These tests are about the three answers it has to tell
 * apart, because two of them look alike and mean opposite things:
 *
 *   - a narrowed licence list  -> offer exactly those;
 *   - an EMPTY licence list    -> this design may not be remixed at all;
 *   - a failure to answer      -> the hub is unreachable, say so.
 *
 * The middle one is the trap. An empty list is "broken" for an ordinary save
 * and "you may not do this" for a remix, and the guard that rejects the first
 * would have silently swallowed the second.
 */

const file = { version: 3, name: "Thing" } as unknown as RcamFile;

function respond(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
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

describe("hubVocabularies", () => {
  test("asks about the parent when there is one", async () => {
    fetchMock.mockResolvedValue(
      respond(200, {
        categories: [{ slug: "other", label: "Other" }],
        licenses: [{ id: "CC-BY-NC-SA-4.0", label: "CC BY-NC-SA 4.0", commercial: false }],
        remixOf: { title: "Flange", license: "CC-BY-NC-SA-4.0", remixable: true },
      }),
    );

    const vocab = await hubVocabularies("jennib/bolt-circle");
    expect(fetchMock.mock.calls[0][0]).toContain("remixOf=jennib%2Fbolt-circle");
    expect(vocab?.licenses.map((l) => l.id)).toEqual(["CC-BY-NC-SA-4.0"]);
    expect(vocab?.remixOf?.remixable).toBe(true);
  });

  test("keeps an empty licence list when it means 'not remixable'", async () => {
    fetchMock.mockResolvedValue(
      respond(200, {
        categories: [{ slug: "other", label: "Other" }],
        licenses: [],
        remixOf: { title: "Private thing", license: "ARR", remixable: false },
      }),
    );

    const vocab = await hubVocabularies("jennib/private-thing");
    expect(vocab, "an empty list here is an answer, not a failure").not.toBeNull();
    expect(vocab?.remixOf?.remixable).toBe(false);
  });

  test("still treats an empty licence list as broken for an ordinary save", async () => {
    fetchMock.mockResolvedValue(
      respond(200, { categories: [{ slug: "other", label: "Other" }], licenses: [] }),
    );
    expect(await hubVocabularies(null)).toBeNull();
  });

  test("falls back to an ordinary save when the parent has gone", async () => {
    fetchMock
      .mockResolvedValueOnce(respond(404, { error: "No such design to remix." }))
      .mockResolvedValueOnce(
        respond(200, {
          categories: [{ slug: "other", label: "Other" }],
          licenses: [{ id: "CC-BY-4.0", label: "CC BY 4.0", commercial: true }],
        }),
      );

    const vocab = await hubVocabularies("jennib/deleted-since");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).not.toContain("remixOf");
    expect(vocab?.licenses.map((l) => l.id)).toEqual(["CC-BY-4.0"]);
    expect(vocab?.remixOf, "nothing to attribute it to any more").toBeUndefined();
  });

  test("does not retry forever when an ordinary fetch 404s", async () => {
    fetchMock.mockResolvedValue(respond(404, {}));
    expect(await hubVocabularies(null)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("saveToHub", () => {
  test("sends the parent as a reference, not an id or a URL", async () => {
    fetchMock.mockResolvedValue(
      respond(201, { url: "https://rcamhub.com/designs/me/x", username: "me", slug: "x" }),
    );

    await saveToHub({
      file,
      title: "Thing",
      category: "other",
      license: "CC-BY-NC-SA-4.0",
      remixOf: "jennib/bolt-circle",
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.remixOf).toBe("jennib/bolt-circle");
  });

  test("sends null rather than omitting it for an ordinary save", async () => {
    fetchMock.mockResolvedValue(
      respond(201, { url: "https://rcamhub.com/designs/me/x", username: "me", slug: "x" }),
    );

    await saveToHub({ file, title: "Thing", category: "other", license: "CC-BY-4.0" });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toHaveProperty("remixOf", null);
  });

  test("embeds the chosen title into the rcam payload name", async () => {
    fetchMock.mockResolvedValue(
      respond(201, { url: "https://rcamhub.com/designs/me/x", username: "me", slug: "x" }),
    );

    const unnamedFile = { ...file, name: "" };
    await saveToHub({ file: unnamedFile, title: "My Special Part", category: "other", license: "CC-BY-4.0" });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.title).toBe("My Special Part");
    expect(body.rcam.name).toBe("My Special Part");
  });
});

describe("the remembered hub origin", () => {
  /**
   * What the save dialog attributes a design to.
   *
   * The hazard is a STALE one. Open somebody's design from the hub, close it,
   * start your own work, save — and without clearing, your own design is
   * published as a remix of theirs, carrying their licence. That is a false
   * attribution in both directions: it credits them for work that is not
   * theirs, and it binds the author to terms nothing of theirs came under.
   */
  test("is remembered, and forgotten on demand", async () => {
    const { forgetHubOrigin, hubOriginRef, rememberHubOrigin } = await import(
      "../src/io/hubLink"
    );

    expect(hubOriginRef()).toBeNull();
    rememberHubOrigin({ username: "jennib", slug: "bolt-circle" });
    expect(hubOriginRef()).toBe("jennib/bolt-circle");
    forgetHubOrigin();
    expect(hubOriginRef()).toBeNull();
  });

  /**
   * And the clearing happens in loadDocument, which every open, import, example
   * and restore funnels through — rather than at each of those call sites, where
   * the one added next year would be the one that forgot.
   *
   * A source assertion because the alternative is standing up a ProjectManager,
   * a document and a History to observe a single statement. What matters is
   * WHERE the call is, and that is what this reads.
   */
  test("is cleared by the single path every document load goes through", () => {
    const src = readFileSync(
      join(__dirname, "..", "src", "io", "projectManager.ts"),
      "utf8",
    );
    const body = src.slice(src.indexOf("  loadDocument("));
    const head = body.slice(0, body.indexOf("applyFile"));

    expect(head, "loadDocument must forget the hub origin before applying a file").toContain(
      "forgetHubOrigin()",
    );
  });
});
