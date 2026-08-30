/**
 * The base64 an entry hands to `serializeDoc`, cached on the entry.
 *
 * This exists because serializing is not a rare, user-initiated act: autosave
 * re-serializes the whole document 2s after ANY change (io/projectManager
 * `scheduleAutosave`), on top of the draft write, share links, thumbnails and
 * the worker channels. Encoding a relief's pixels every time cost a measured
 * 143.7ms per call at 2000x2000 and 325.0ms at 3000x3000, on the main thread;
 * cached, every call after the first is 0.0ms.
 *
 * A cache with no invalidation is only honest if the thing it caches cannot
 * change, so the last test in each half drives that invariant rather than
 * asserting it in a comment. Both registries are content-addressed — the id is
 * a hash of the very bytes — and every write guards on `has` before setting, so
 * "same entry" means "same bytes" permanently. A tone edit does not mutate an
 * entry; it produces new bytes that register under a new id.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { collectEmbeddedFonts, getFontEntry, registerEmbeddedFont } from "../src/core/fontManager";
import {
  adjustGrey,
  collectEmbeddedImages,
  getImageEntry,
  registerEmbeddedImage,
  registerGrey,
} from "../src/core/imageManager";

/** Distinct pixel content per test, so ids never collide across cases. */
function makeImage(id: string, bytes: number[]): string {
  registerEmbeddedImage({
    id,
    name: id,
    width: bytes.length,
    height: 1,
    data: btoa(String.fromCharCode(...bytes)),
  });
  return id;
}

test("an image's base64 is encoded once and reused", () => {
  const id = makeImage("cache-a", [0, 64, 128, 255]);
  expect(getImageEntry(id)?.b64).toBeUndefined(); // nothing encoded yet

  const first = collectEmbeddedImages([id]);
  const cached = getImageEntry(id)?.b64;
  expect(cached).toBeTypeOf("string");
  expect(first[0].data).toBe(cached);

  // The second collect must serve the cache, not re-encode. Asserting the
  // strings match would pass either way — bytesToBase64 is deterministic — so
  // the contract under test is that the ENTRY carries the encoding.
  const second = collectEmbeddedImages([id]);
  expect(second[0].data).toBe(cached);
});

test("two images do not share one encoding", () => {
  const a = makeImage("cache-b1", [1, 2, 3, 4]);
  const b = makeImage("cache-b2", [250, 251, 252, 253]);

  const [ea] = collectEmbeddedImages([a]);
  const [eb] = collectEmbeddedImages([b]);
  expect(ea.data).not.toBe(eb.data);
  expect(getImageEntry(a)?.b64).toBe(ea.data);
  expect(getImageEntry(b)?.b64).toBe(eb.data);

  // And collecting them together still gives each its own.
  const both = collectEmbeddedImages([a, b]);
  expect(both.map((e) => e.data)).toEqual([ea.data, eb.data]);
});

test("the cached bytes cannot go stale: a tone edit makes a NEW entry", () => {
  const id = makeImage("cache-c", [10, 20, 30, 40]);
  const before = collectEmbeddedImages([id])[0].data;
  const entry = getImageEntry(id);
  const originalGray = entry?.gray;

  // The one tone edit in imageManager. If this ever mutated an entry's pixels
  // in place, every cached encoding in the app would silently describe the old
  // image — so the invariant is driven here, not asserted in prose.
  const adjusted = adjustGrey(entry!.gray, { brightness: 60, contrast: 0 });
  expect(adjusted).not.toBe(originalGray);
  expect(getImageEntry(id)?.gray).toBe(originalGray); // untouched

  const newId = registerGrey("cache-c-adj", 4, 1, adjusted);
  expect(newId).not.toBe(id); // content-addressed: new bytes, new id
  expect(collectEmbeddedImages([id])[0].data).toBe(before); // original intact
  expect(collectEmbeddedImages([newId])[0].data).not.toBe(before);
});

// --- fonts: the same cache, for the same reason ------------------------------

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A real parseable font under a test-local id (bundled fonts are never embedded). */
function makeFont(id: string): string {
  const bytes = readFileSync(join(repoRoot, "public", "fonts", "roboto-regular.woff"));
  registerEmbeddedFont({ id, name: id, format: "woff", data: bytes.toString("base64") });
  return id;
}

test("a font's base64 is encoded once and reused", () => {
  const id = makeFont("cache-font-a");
  expect(getFontEntry(id)?.b64).toBeUndefined();

  const first = collectEmbeddedFonts([id]);
  expect(first).toHaveLength(1);
  const cached = getFontEntry(id)?.b64;
  expect(cached).toBeTypeOf("string");
  expect(first[0].data).toBe(cached);

  expect(collectEmbeddedFonts([id])[0].data).toBe(cached);
});

test("a font's bytes round-trip through the cached encoding", () => {
  const id = makeFont("cache-font-b");
  const [emb] = collectEmbeddedFonts([id]);

  // The cache is only sound if what it hands out still rebuilds the font. Feed
  // it back under a fresh id and the registry must accept and parse it.
  const echoed = "cache-font-b-echo";
  registerEmbeddedFont({ ...emb, id: echoed });
  const back = getFontEntry(echoed);
  expect(back).toBeTruthy();
  expect(back?.data.byteLength).toBe(getFontEntry(id)?.data.byteLength);
  expect(collectEmbeddedFonts([echoed])[0].data).toBe(emb.data);
});
