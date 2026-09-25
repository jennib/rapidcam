import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { globSync } from "node:fs";

/**
 * No UI file may print a millimetre value with "mm" welded on.
 *
 * This replaces a grep. The units work has been redone four times now — the CAM
 * dialog, then the tool library, then the generator dialog, then the properties
 * bar — and each round ended by declaring the surface clean, because each round
 * ended with a *command a person has to remember to run*. The one recorded for
 * the last sweep was:
 *
 *     grep -rn 'toFixed(' src/ui/ --include=*.ts \
 *       | grep -v 'formatLength\|formatAngle\|formatFeed\|toFixed(0)'
 *
 * It has two holes, both found by auditing rather than by the grep:
 *
 *  - **It is keyed to `toFixed`.** `stlImportDialog` routes every readout
 *    through one shared `fmt()` helper, so its seven raw-mm readouts contain no
 *    `toFixed` at all. Worse, the single line that DOES — `v >= 100 ?
 *    v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)` — is thrown away by
 *    the `grep -v 'toFixed(0)'` exemption, because the exemption matches a
 *    substring of a line that is not exempt. A whole dialog, invisible.
 *  - **It only runs when someone runs it.** `imageTraceDialog` was written on
 *    2026-08-24, the day AFTER the sweep that declared the surface clean, and
 *    imported nothing from `core/units`.
 *
 * So this looks for the SYMPTOM instead of one spelling of the cause: a value
 * interpolated with `mm` immediately after it, or a unit-taking formatter
 * called with a literal `"mm"`. Neither depends on how the number was rounded.
 *
 * Scope is `src/ui` because that is where the sweep looked and where the bugs
 * have been. Generators have their own guard (`test/generatorUnits.test.ts`,
 * via `ParamSpec.unit`); `src/cam` is deliberately excluded — see the allow-list.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

/** A value interpolated with `mm` right after it: `${x} mm`, `${x}mm`. */
const INTERPOLATED_MM = /\$\{[^}]*\}\s*mm\b/;
/** A unit-taking formatter pinned to millimetres: `formatLength(x, "mm")`. */
const HARDCODED_UNIT_ARG =
  /(?:formatLength|formatLengthWithUnit|formatCanvasSize|formatFeed)\s*\([^)]*"mm"/;

/**
 * Files allowed to say "mm", each because the millimetre is the subject rather
 * than the display unit. Keyed by file so a NEW raw-mm line in one of these
 * still needs a human to look; the point is that no new FILE joins quietly.
 */
const ALLOWED: Record<string, string> = {
  "src/ui/postSettingsDialog.ts":
    "GRBL's steps/mm is literally steps per millimetre — a controller setting, not a length.",
  "src/ui/camBar/camExportService.ts":
    "The export preview describes the POSTED PROGRAM, and RapidCAM posts everything in mm (it emits G21). " +
    "Every pre-flight finding sharing that screen is in mm too, so converting the stock label alone " +
    "would make it the one line on the screen measured differently from the job it describes.",
};

function offenders(): { file: string; line: number; text: string }[] {
  const files = globSync("src/ui/**/*.ts", { cwd: repoRoot }).map((f) =>
    relative(repoRoot, join(repoRoot, f)).split("\\").join("/"),
  );
  // The glob resolving to nothing looks exactly like every file being clean.
  expect(files.length, "the source glob found no UI files — the scan is broken").toBeGreaterThan(
    20,
  );

  const found: { file: string; line: number; text: string }[] = [];
  for (const file of files) {
    const lines = readFileSync(join(repoRoot, file), "utf8").split("\n");
    lines.forEach((raw, i) => {
      const text = raw.trim();
      if (text.startsWith("//") || text.startsWith("*")) return; // prose, including notes about this very bug
      if (INTERPOLATED_MM.test(raw) || HARDCODED_UNIT_ARG.test(raw)) {
        found.push({ file, line: i + 1, text: text.slice(0, 120) });
      }
    });
  }
  return found;
}

describe("no UI surface prints raw millimetres", () => {
  it("finds nothing outside the allow-list", () => {
    const bad = offenders().filter((o) => !(o.file in ALLOWED));
    expect(
      bad,
      bad.length === 0
        ? ""
        : `raw millimetres in the UI:\n${bad
            .map((o) => `  ${o.file}:${o.line}  ${o.text}`)
            .join("\n")}\n\n` +
            "A length shown to the user goes through core/units with doc.displayUnit. " +
            "If this one genuinely means millimetres (a controller setting, a posted " +
            "program), add the FILE to ALLOWED with the reason.",
    ).toEqual([]);
  });

  it("still detects the lines it is allowed to ignore", () => {
    // The control. Every assertion above is a NEGATIVE one, and a scanner that
    // matched nothing — a broken regex, a glob pointing at the wrong tree, a
    // comment filter that ate every line — would satisfy it perfectly. This is
    // the positive half: the allow-listed files must still be FOUND, not merely
    // absent from the failure list.
    const all = offenders();
    for (const file of Object.keys(ALLOWED)) {
      expect(
        all.some((o) => o.file === file),
        `${file} is allow-listed but the scan no longer finds anything in it — ` +
          "either it was cleaned up (remove it from ALLOWED) or the scan has stopped working.",
      ).toBe(true);
    }
  });
});
