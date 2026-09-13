import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEGREE_DIMENSION_TYPES, type DimensionType } from "../src/model/dimensions";

/**
 * Both documents must name every degrees-valued dimension type as degrees.
 *
 * The claim "all angles are radians" is the kind of sentence this repo has
 * learned not to trust: true of almost everything, false of exactly the two
 * types an LLM is most likely to emit from a formula, and stated in three places
 * that disagreed. `docs/rcam-format-v3.md` said `value` is "mm, or radians for
 * `type: "angle"`" twenty lines above a table listing two types as DEGREES, and
 * called `angle-x` "the one angular type stored in degrees" on the row directly
 * above `arc-sweep`. `public/llms.txt` said all angles are radians and mentioned
 * neither — and that file exists precisely because some AI tools fetch one URL
 * and read nothing else.
 *
 * Believing it fails silently. `{"type": "angle-x", "value": 0.785}`, meaning
 * 45°, lands a line at 0.785° — a drawing that looks plausible and is wrong.
 *
 * The set is imported, never restated here: a third degrees-valued type added
 * later must be documented in both files or this fails, which is the drift the
 * three disagreeing copies were.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(repoRoot, p), "utf8");

const SURFACES = [
  ["public/llms.txt", read("public/llms.txt")],
  ["docs/rcam-format-v3.md", read("docs/rcam-format-v3.md")],
] as const;

/** Lines mentioning `type`, for asking what each says about its unit. */
function linesNaming(text: string, type: string): string[] {
  return text.split("\n").filter((l) => l.includes(`\`${type}\``) || l.includes(type));
}

describe("the documents agree with the code about angle units", () => {
  it("there are degrees-valued types to check, and they are real ones", () => {
    // The instrument. An empty set makes every loop below a green run over
    // nothing, which is how this class of guard usually fails.
    expect(DEGREE_DIMENSION_TYPES.length).toBeGreaterThan(0);
    const known: DimensionType[] = ["angle-x", "arc-sweep", "angle", "distance"];
    for (const t of DEGREE_DIMENSION_TYPES) expect(known).toContain(t);
  });

  for (const [name, text] of SURFACES) {
    describe(name, () => {
      for (const type of DEGREE_DIMENSION_TYPES) {
        it(`names ${type} and says it is in degrees`, () => {
          const lines = linesNaming(text, type);
          expect(lines.length, `${name} never mentions ${type}`).toBeGreaterThan(0);
          const saysDegrees = lines.some((l) => /degree/i.test(l) || l.includes("°"));
          expect(
            saysDegrees,
            `${name} mentions ${type} but never says it is in degrees:\n  ${lines.join("\n  ")}`,
          ).toBe(true);
        });
      }

      it("does not claim angles are radians without qualifying it", () => {
        // The sentence that was wrong in both files. It may still appear — the
        // rule IS radians for everything else — but not on its own: the same
        // line has to carry the exception, or a reader who stops there is
        // misinformed, which is exactly what happened.
        const offenders = text
          .split("\n")
          .filter((l) => /angles?\s+(are|is)\s+.*radian/i.test(l))
          .filter((l) => !/degree/i.test(l) && !/except/i.test(l));
        expect(
          offenders,
          `unqualified "angles are radians" in ${name}:\n  ${offenders.join("\n  ")}`,
        ).toEqual([]);
      });
    });
  }

  it("a radians-valued type is NOT described as degrees", () => {
    // The control. Every assertion above wants the word "degrees" near a type
    // name, and a document that simply said "degrees" on every line would pass
    // all of them.
    expect(DEGREE_DIMENSION_TYPES).not.toContain("angle" as DimensionType);
    const guide = read("docs/rcam-format-v3.md");
    const angleRow = guide
      .split("\n")
      .find((l) => l.trimStart().startsWith("| `angle` |") && /radian/i.test(l));
    expect(angleRow, "the guide should still document `angle` as radians").toBeDefined();
  });
});
