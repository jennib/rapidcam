import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every field the schema accepts is described in the authoring guide.
 *
 * The two are published together and sold as a pair: the schema is "the
 * machine-readable contract", `docs/rcam-format-v3.md` is "the human- and
 * AI-readable authoring guide — point-key vocabulary, constraint semantics, CAM
 * operations, and gotchas the schema can't express". A field in one and not the
 * other is a field an author can only discover by reading JSON Schema, which is
 * the thing the guide exists to spare them.
 *
 * Five had slipped through when this was written, and one of them was not a
 * field but a whole collection: `features[]` — re-editable generator output,
 * with `generatorId`, `groupId` and `keyIds` — appeared nowhere in the guide,
 * not even in its top-level shape. `rasterDither` (five dithering modes for a
 * laser raster) and a polygon's `sides` were the others.
 *
 * CLAUDE.md already asks for all four surfaces to be updated together when a
 * persisted field changes. This is that rule, executable.
 */

const root = process.cwd();
const schema = JSON.parse(
  readFileSync(join(root, "public/schema/rcam-v3.schema.json"), "utf8"),
) as unknown;
const guide = readFileSync(join(root, "docs/rcam-format-v3.md"), "utf8");

/** Every property name the schema declares, at any depth. */
function schemaProperties(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const v of node) schemaProperties(v, out);
  } else if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    if (o.properties && typeof o.properties === "object") {
      for (const k of Object.keys(o.properties as object)) out.add(k);
    }
    for (const v of Object.values(o)) schemaProperties(v, out);
  }
  return out;
}

/**
 * Property names the guide deliberately does not spell out, with the reason.
 *
 * Empty on purpose right now. It exists so that the first genuinely
 * guide-irrelevant field has somewhere to go WITH a cause attached, rather than
 * the check being loosened — which is how the last allow-list in this repo ended
 * up recording a bug as legitimate.
 */
const NOT_IN_THE_GUIDE: Record<string, string> = {};

describe("the authoring guide covers the published schema", () => {
  const props = schemaProperties(schema);

  it("both documents are readable and non-trivial", () => {
    // The instrument. A schema that failed to parse into properties, or a guide
    // read as an empty string, would make every name below "documented".
    expect(props.size).toBeGreaterThan(100);
    expect(guide.length).toBeGreaterThan(20000);
  });

  it("every schema property is mentioned in the guide", () => {
    // Whole words, not substrings. A plain `includes` passes on any longer name
    // that merely CONTAINS the field — `params` would be satisfied by
    // `paramExprs`, `sides` by "besides" — and it let the first version of this
    // test survive its own mutation: renaming `rasterDither` to `rasterDitherXX`
    // in the guide changed nothing, because the substring was still there.
    const mentions = (p: string) => new RegExp(`\\b${p}\\b`).test(guide);
    const missing = [...props]
      .filter((p) => !(p in NOT_IN_THE_GUIDE))
      .filter((p) => !mentions(p))
      .sort();
    expect(
      missing,
      `schema fields the authoring guide never mentions: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("every allow-listed name is still in the schema", () => {
    // An entry that no longer corresponds to anything is a decision outliving
    // its cause. Delete the entry, not the assertion.
    const stale = Object.keys(NOT_IN_THE_GUIDE).filter((p) => !props.has(p));
    expect(stale, `allow-listed but no longer in the schema: ${stale.join(", ")}`).toEqual([]);
  });
});
