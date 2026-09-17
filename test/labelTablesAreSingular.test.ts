import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONSTRAINT_LABELS } from "../src/model/constraints";
import { DIM_LABELS } from "../src/ui/dimensionLabels";

/**
 * A user-facing name is written ONCE.
 *
 * Both of this repo's label tables had been copied into a panel and then drifted,
 * and neither drift was visible from either file alone.
 *
 *  - `DIM_LABELS` lived in `designTree.ts` AND `propertiesBar.ts`: "Arc length" /
 *    "Arc Length", "Line to line" / "Line to Line", and `circle-gap` was "Gap" in
 *    one and "Circle Gap" in the other.
 *  - `CONSTRAINT_LABELS` lived in `model/constraints.ts` AND as `CON_LABELS` in
 *    `propertiesBar.ts`, and those differed in MEANING, not just case: the
 *    `center` constraint was "Follow centre" in the constraint bar and the tree —
 *    which is what it does, a one-way follow — and plainly "Center" in the
 *    properties panel, which suggests something symmetric. `angle` was "Lock
 *    angle" against "Angle", `fixedPoint` "Fix point" against "Fixed Point".
 *
 * So the same object was named differently depending on which side of the window
 * you read, and one of the names was misleading about what the constraint does.
 *
 * This scans SOURCE rather than comparing two imported tables on purpose: once
 * the duplicate is deleted there is no second table to compare, and the failure
 * mode being guarded is somebody declaring a fresh one.
 */

const SRC = join(process.cwd(), "src");

/** Every .ts file under src/, recursively. */
function sources(dir = SRC, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) sources(full, out);
    else if (e.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** Where each table is allowed to be declared, by path suffix. */
const OWNERS: Record<string, string> = {
  DimensionType: "ui/dimensionLabels.ts",
  ConstraintType: "model/constraints.ts",
};

describe("label tables are singular", () => {
  const files = sources();

  it("the scan reaches the codebase at all", () => {
    // Assert the instrument first: a broken walk reports every table singular by
    // having read nothing.
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.endsWith("propertiesBar.ts"))).toBe(true);
  });

  for (const [type, owner] of Object.entries(OWNERS)) {
    it(`only ${owner} declares a *_LABELS Record<${type}, string>`, () => {
      // Matched on the LABELS name as well as the type. Several legitimate
      // tables share the shape without being names — `CONSTRAINT_GLYPH` and
      // `CONSTRAINT_ICONS` are both `Record<ConstraintType, string>`, and a rule
      // that forbade those would be wrong and would get deleted rather than
      // obeyed.
      const re = new RegExp(`\\w*LABELS\\s*:\\s*Record<\\s*${type}\\s*,\\s*string\\s*>\\s*=`);
      const declarers = files
        .filter((f) => re.test(readFileSync(f, "utf8")))
        .map((f) => f.replace(SRC, "src").replace(/\\/g, "/"));

      // Positive control: the owner really does declare one, so a typo'd regex
      // that matches nothing cannot pass this as "no duplicates".
      expect(
        declarers.some((f) => f.endsWith(owner)),
        `${owner} declares none`,
      ).toBe(true);
      expect(declarers, `a second Record<${type}, string> exists`).toHaveLength(1);
    });
  }

  it("the tables are non-empty and every value is distinct", () => {
    for (const [name, table] of [
      ["DIM_LABELS", DIM_LABELS],
      ["CONSTRAINT_LABELS", CONSTRAINT_LABELS],
    ] as const) {
      const values = Object.values(table);
      expect(values.length, `${name} is empty`).toBeGreaterThan(8);
      expect(new Set(values).size, `${name} gives two types the same name`).toBe(values.length);
    }
  });
});
