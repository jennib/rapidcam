/**
 * Every field of each persisted interface is declared in the .rcam schema, and
 * vice versa — `CAMOperation`, `ToolDef`, `LayerDef` and `GroupDef`.
 *
 * `serializeDoc` writes these collections VERBATIM and every one of the four
 * `$defs` is `additionalProperties: false`, so a field the code persists but the
 * schema does not declare saves fine, loads fine, and then fails the app's own
 * validator — the failure mode `CLAUDE.md` calls out and this project keeps
 * meeting.
 *
 * `rcam-schema.test.ts` already guards this through a kitchen-sink document, and
 * its own comment names the catch:
 *
 * > "If someone adds a field to CAMOperation **(and sets it here)** without
 * > declaring it in the schema, this fails."
 *
 * That parenthesis is the whole gap. The kitchen sink only covers a field
 * somebody remembered to set on it, so a new field that nobody adds there is
 * invisible to it — and remembering is exactly what the four-place checklist
 * already asks for. This asserts the same invariant without depending on
 * anybody's discipline, by reading the two declarations and comparing them.
 *
 * Reading TypeScript as text is not elegant. It is what makes the check
 * independent: types are erased at runtime, so there is no object to enumerate,
 * and every runtime stand-in (`DEFAULTS`, a sample op) is itself a hand-kept
 * list with the same weakness. `helpContent.test.ts` already reads a source file
 * for the same reason.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

/**
 * The persisted interfaces and the `$defs` they are written into.
 *
 * All four are `additionalProperties: false`, so all four have the same failure
 * mode; `CAMOperation` is only the one that meets it most often because it is
 * the one that keeps gaining fields.
 */
const PAIRS: ReadonlyArray<{ file: string[]; iface: string; def: string }> = [
  { file: ["src", "cam", "types.ts"], iface: "CAMOperation", def: "operation" },
  { file: ["src", "cam", "types.ts"], iface: "ToolDef", def: "tool" },
  { file: ["src", "model", "document.ts"], iface: "LayerDef", def: "layer" },
  { file: ["src", "model", "document.ts"], iface: "GroupDef", def: "group" },
];

/** Field names declared directly on a named interface. */
function interfaceFields(file: string[], iface: string): string[] {
  const src = readFileSync(join(repoRoot, ...file), "utf8");
  const start = src.indexOf(`export interface ${iface}`);
  if (start < 0) throw new Error(`${iface} not found in ${file.join("/")} — has it been renamed?`);

  // Walk braces rather than regex the body: the interface contains nested object
  // types, and a lazy match would stop at the first inner `}`.
  const i = src.indexOf("{", start);
  let depth = 0;
  let j = i;
  for (; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) break;
  }
  const body = src
    .slice(i + 1, j)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");

  // Counted by BRACE DEPTH, not by indent. Matching "exactly two spaces then a
  // name" looked equivalent and was not: strip an inline comment from in front
  // of a member and the indent becomes three, so the field vanishes from the set
  // and this guard reports agreement it never checked. A mutation test caught
  // that — the first version of this survived a field added to the interface.
  const out = new Set<string>();
  let d = 0;
  for (const line of body.split("\n")) {
    const m = d === 0 ? /^\s*([A-Za-z_][A-Za-z0-9_]*)\??\s*:/.exec(line) : null;
    if (m) out.add(m[1]);
    for (const ch of line) {
      if (ch === "{" || ch === "(" || ch === "[") d++;
      else if (ch === "}" || ch === ")" || ch === "]") d--;
    }
  }
  return [...out].sort();
}

function schemaProps(def: string): string[] {
  const schema = JSON.parse(
    readFileSync(join(repoRoot, "public", "schema", "rcam-v3.schema.json"), "utf8"),
  ) as { $defs?: Record<string, { properties?: Record<string, unknown> }> };
  const d = schema.$defs?.[def];
  if (!d?.properties) throw new Error(`$defs.${def}.properties missing from the schema`);
  return Object.keys(d.properties).sort();
}

describe.each(PAIRS)("$iface and the schema's $$defs.$def", ({ file, iface, def }) => {
  const code = () => interfaceFields(file, iface);
  const declared = () => schemaProps(def);

  it("parses a plausible number of fields from each side", () => {
    // The control. A brace walk that drifts, or a $defs key that moves, would
    // otherwise leave both sets empty and the comparisons below trivially true —
    // the shape of vacuous green this repo keeps meeting. Seven is under the
    // smallest of the four (LayerDef, 8) and far under the largest.
    expect(code().length).toBeGreaterThan(7);
    expect(declared().length).toBeGreaterThan(7);
  });

  it("declares in the schema every field the code persists", () => {
    const missing = code().filter((f) => !declared().includes(f));
    expect(
      missing,
      `${iface} fields absent from $defs.${def}. The schema is ` +
        `additionalProperties:false, so saving one of these produces a file the app ` +
        `itself rejects. Declare them, and take the rest of the checklist in CLAUDE.md ` +
        `while you are there: docs/rcam-format-v3.md, public/llms.txt, and the ` +
        `kitchen-sink case in rcam-schema.test.ts.`,
    ).toEqual([]);
  });

  it("carries no field in the schema the code has dropped", () => {
    // The mirror. A field removed from the interface but left in the schema is
    // not a load failure, it is a promise to readers of the published format
    // that the app no longer keeps — and the format is mirrored publicly.
    const orphans = declared().filter((f) => !code().includes(f));
    expect(
      orphans,
      `$defs.${def} declares fields ${iface} no longer has. The format is published ` +
        `to jennib/rcamhub-rcam-format, so this is a documented field that does nothing.`,
    ).toEqual([]);
  });
});
