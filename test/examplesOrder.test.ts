import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, test, expect } from "vitest";
import { loadFromFile } from "../src/core/fontManager";
import { applyFile } from "../src/io/fileio";
import { getExamples, ORDER } from "../src/io/examples";
import { CADDocument } from "../src/model/document";
import type { RectEntity, TextEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";

beforeAll(async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const bytes = readFileSync(join(here, "..", "public", "fonts", "roboto-regular.woff"));
  const fakeFile = {
    name: "roboto.woff",
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
  await loadFromFile(fakeFile);
});

test("bundled examples are ordered by tier, not alphabetically", () => {
  const names = getExamples().map((e) => e.name);

  // Sanity: the known examples are present.
  for (const n of ["Keychain Tag", "Mounting Plate", "Enclosure Lid"]) {
    expect(names).toContain(n);
  }

  expect(names.indexOf("Keychain Tag")).toBeLessThan(names.indexOf("Enclosure Lid"));
  expect(names.indexOf("Mounting Plate")).toBeLessThan(names.indexOf("Mounting Plate + CAM"));
});

test("keychain-tag example centers text and grows rectangle with text size", () => {
  const examples = getExamples();
  const keychain = examples.find((e) => e.name === "Keychain Tag");
  expect(keychain).toBeDefined();
  // Ids are semantic since the example moved to scripts/build-keychain-tag.ts —
  // `ent-tag-body` rather than `ent1`, which is the counter shape `COUNTER_ID_RE`
  // exists to keep out of persisted files. The margins are the growth mechanism
  // and are what this test is really about, so they are still named explicitly.
  const level = (keychain!.file.constraints as any[])?.find(
    (c) => c.id === "con-tag-name-level",
  );
  expect(level?.type).toBe("horizontal");
  expect(level?.points).toEqual([
    { entityId: "ent-tag-hole", key: "c" },
    { entityId: "ent-tag-name", key: "center" },
  ]);
  const marginL = (keychain!.file.dimensions as any[])?.find(
    (d) => d.id === "dim-tag-margin-left",
  );
  expect(marginL?.type).toBe("horizontal");
  expect(marginL?.points).toEqual([
    { entityId: "ent-tag-hole", key: "c" },
    { entityId: "ent-tag-name", key: "mid_l" },
  ]);
  const marginR = (keychain!.file.dimensions as any[])?.find(
    (d) => d.id === "dim-tag-margin-right",
  );
  expect(marginR?.type).toBe("horizontal");
  expect(marginR?.points).toEqual([
    { entityId: "ent-tag-name", key: "mid_r" },
    { entityId: "ent-tag-body", key: "br" },
  ]);
  // The tag must have NO width dimension: the width is derived from the name
  // plus its margins, and dimensioning it would freeze the thing being shown.
  const widthDim = (keychain!.file.dimensions as any[])?.find(
    (d) =>
      d.type === "horizontal" &&
      d.points?.[0]?.entityId === "ent-tag-body" &&
      d.points?.[1]?.entityId === "ent-tag-body",
  );
  expect(widthDim, "a width dimension would stop the tag growing").toBeUndefined();

  const doc = new CADDocument({ width: 200, height: 100 });
  applyFile(doc, keychain!.file);
  const res1 = solve(doc);
  expect(res1.converged).toBe(true);

  const rect = doc.entities.find((e) => e.type === "rectangle") as RectEntity;
  const text = doc.entities.find((e) => e.type === "text") as TextEntity;
  const initialWidth = rect.width;

  // Edit text to a long string (e.g. NAMEzcvzcv) -> rectangle must grow
  text.text = "NAMEzcvzcv";
  const res2 = solve(doc);
  expect(res2.converged).toBe(true);
  expect(rect.width).toBeGreaterThan(initialWidth + 20);
  expect(rect.p1.x).toBeCloseTo(text.getPoint("mid_r").x + 12, 2);
  expect(text.getPoint("mid_l").x).toBeCloseTo(25 + 12, 2);
  expect(text.getPoint("center").y).toBeCloseTo(24, 2);
});

/**
 * Every bundled example has a place in the learning order and a blurb.
 *
 * Neither was guarded, and both had already slipped. `rcam-logo.rcam` carries a
 * DESCRIPTION but no ORDER entry, so it falls through to the alphabetical tail
 * while `examples/README.md` presents it as a "Bonus" section sitting between
 * Tier 2 and Tier 3 — the documented learning order and the one the welcome
 * screen actually shows disagree about where it is.
 *
 * The failure mode for a NEW example is worse than untidy: `ORDER` is opt-in, so
 * one added without an entry silently lands at the end, and one added without a
 * DESCRIPTION renders a card with a title and blank space under it. Neither
 * breaks a test today; both look like someone forgot, because someone did.
 */
test("every example is placed in the learning order and described", () => {
  const entries = getExamples();
  // The instrument: an empty list would satisfy every `for` below.
  expect(entries.length).toBeGreaterThan(10);

  const undescribed = entries.filter((e) => !e.description).map((e) => e.name);
  expect(undescribed, `examples with no welcome-screen blurb: ${undescribed.join(", ")}`).toEqual(
    [],
  );

  // ORDER is opt-in, so an example missing from it does not fail — it just
  // drifts to the alphabetical tail, which is what happened to rcam-logo.
  const files = readdirSync(join(dirname(fileURLToPath(import.meta.url)), "..", "examples"))
    .filter((f) => f.endsWith(".rcam"));
  expect(files.length).toBe(entries.length); // nothing skipped as malformed
  const unplaced = files.filter((f) => !ORDER.includes(f));
  expect(unplaced, `examples with no place in the learning order: ${unplaced.join(", ")}`).toEqual(
    [],
  );

  // And ORDER must not name a file that no longer exists, which would silently
  // stop ordering whatever it was meant to position.
  const ghosts = ORDER.filter((f) => !files.includes(f));
  expect(ghosts, `ORDER names files that are not there: ${ghosts.join(", ")}`).toEqual([]);
});
