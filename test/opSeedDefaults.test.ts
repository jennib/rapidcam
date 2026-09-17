import { describe, it, expect } from "vitest";
import { DEFAULTS, opSeedDefaults } from "../src/cam/types";
import { formatLength, parseLength } from "../src/core/units";

/**
 * The numbers a new operation arrives with, per unit.
 *
 * `DEFAULTS` is deliberately NOT unit-aware and must stay that way: it is also
 * the fallback for a field a saved `.rcam` omits, so making it depend on the
 * display unit would make a file's meaning depend on a setting the file does
 * not carry. Only the dialog's seeding varies.
 *
 * The rule this file exists to hold is narrower than "convert the defaults",
 * and was learned by getting it wrong: **a round default has to survive being
 * displayed.** 1/16in is the conventional stepdown for a quarter-inch cutter,
 * and inches render to three decimals, so it reaches the box as "0.063" — no
 * longer a number anybody chose, which was the entire complaint about the
 * converted metric values in the first place.
 */
describe("the inch seed", () => {
  const mm = DEFAULTS;
  const inch = opSeedDefaults("in");

  it("leaves the millimetre column exactly as it was", () => {
    // The control. Everything below compares the two columns, and if the metric
    // one were also being generated they could agree while both being wrong.
    expect(opSeedDefaults("mm")).toBe(DEFAULTS);
  });

  it("changes the fields a shop picks by convention", () => {
    expect(inch.diameter).toBeCloseTo(6.35, 6); // 1/4"
    expect(inch.depth).toBeCloseTo(-3.175, 6); // 1/8"
    expect(inch.safeZ).toBeCloseTo(5.08, 6); // 0.2"
    expect(inch.feedrate).toBeCloseTo(1016, 6); // 40 in/min
    expect(inch.plungeRate).toBeCloseTo(304.8, 6); // 12 in/min
  });

  it("leaves the unit-free and fineness fields alone", () => {
    // Stepover is a ratio and spindle speed is rpm — neither has a unit to be
    // wrong in. The v-carve pitch and raster interval are quality settings
    // derived from the tool and the material, not round numbers anyone picks,
    // so giving them an inch "convention" would invent one rather than follow it.
    for (const k of [
      "stepover",
      "spindleSpeed",
      "vAngle",
      "tipAngle",
      "vStep",
      "rasterLineInterval",
      "startDepth",
      "peckDepth",
    ] as const) {
      expect(inch[k], k).toBe(mm[k]);
    }
  });

  it("every seeded length survives its own display", () => {
    // The rule, as a guard rather than a judgement call: whatever the box shows
    // must parse back to the value that was seeded. A default that cannot
    // round-trip its own rendering is not round, it just looks round in mm.
    const lengths = [
      "diameter",
      "depth",
      "safeZ",
      "stepdown",
      "finishAllowance",
      "chamferWidth",
      "pocketDepth",
    ] as const;
    let checked = 0;
    for (const k of lengths) {
      const seeded = inch[k] as number;
      if (seeded === (mm[k] as number)) continue; // not part of the inch column
      const shown = formatLength(seeded, "in");
      expect(parseLength(shown, "in"), `${k} shows as "${shown}" and cannot come back`).toBeCloseTo(
        seeded,
        6,
      );
      checked++;
    }
    // Without this the loop passes by skipping everything the day the table empties.
    expect(checked, "no inch length was actually checked").toBeGreaterThanOrEqual(5);
  });

  it("is not simply the metric column converted", () => {
    // What the whole change is about: 6mm displayed in inches is 0.236, which
    // reads as a measurement of something rather than a choice.
    expect(inch.diameter).not.toBeCloseTo(mm.diameter, 6);
    expect(formatLength(inch.diameter, "in")).toBe("0.250");
    expect(formatLength(mm.diameter, "in")).toBe("0.236");
  });
});
