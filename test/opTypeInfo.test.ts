import { describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import {
  blurbFor,
  labelFor,
  OP_TYPE_BY_COMBO,
  OP_TYPES,
  opTypesFor,
} from "../src/ui/camBar/opTypeInfo";
import { AUTO_NAME_RE, autoName, isValidFor } from "../src/ui/camBarHelpers";

/**
 * The op-type table is the single source for every name the CAM UI shows, and
 * its `blurb`/`pairsWith` strings are CLAIMS ABOUT THE GENERATOR shown to
 * someone deciding what to cut.
 *
 * Both halves have burned this codebase before. The names existed in three
 * places and drifted, so a facing op arrived called "Drill 1" (f2aa2e0). And the
 * in-app help documented `Math.*` functions, a `#var` prefix and keybindings
 * that had never existed (4889763) — descriptions written from intent rather
 * than from the code.
 *
 * So: tests here pin the table against the things that can be checked
 * mechanically, and — following `test/helpContent.test.ts` — assert against the
 * CLAIM, not against the wording, so a rephrase doesn't redden and a behaviour
 * change does.
 */

/**
 * Totality is NOT asserted here anymore. It used to be, against a hand-written
 * `ALL_COMBOS: OpCombo[]` — and an array is never required to be exhaustive, so
 * the guard passed straight through the most likely mistake: edit the table and
 * that list the same way, and every test in this file stayed green.
 *
 * The table is now an object keyed by combo, checked with
 * `satisfies Record<OpCombo, OpTypeBody>`, so a missing, extra or misspelled
 * member is a compile error and no runtime assertion can add anything.
 */

describe("every row is filled in", () => {
  test("every type has a name, a label, a blurb, and at least one machine", () => {
    const bad: string[] = [];
    for (const t of OP_TYPES) {
      if (!t.name.trim()) bad.push(`${t.combo}: empty name`);
      if (!t.label.trim()) bad.push(`${t.combo}: empty label`);
      if (!t.blurb.trim()) bad.push(`${t.combo}: empty blurb`);
      if (t.machines.length === 0) bad.push(`${t.combo}: no machines`);
    }
    expect(bad).toEqual([]);
  });

  test("names are unique — two types sharing one would break auto-naming", () => {
    const names = OP_TYPES.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("the three copies that used to drift now agree", () => {
  test("AUTO_NAME_RE matches what autoName produces, for every type", () => {
    // The drift that shipped: a name the regex misses is treated as user-typed,
    // so the dialog silently stops renaming it when the type changes.
    const doc = new CADDocument({ width: 200, height: 200 });
    const missed = OP_TYPES.map((t) => t.combo).filter((c) => !AUTO_NAME_RE.test(autoName(c, doc)));
    expect(missed).toEqual([]);
  });

  test("autoName uses the table's name, not a parallel list", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const wrong = OP_TYPES.filter((t) => autoName(t.combo, doc) !== `${t.name} 1`).map(
      (t) => t.combo,
    );
    expect(wrong).toEqual([]);
  });

  test("a name that is NOT auto-generated is not matched", () => {
    // Positive control: without this the regex could match everything and the
    // test above would pass vacuously.
    expect(AUTO_NAME_RE.test("Pocket 2")).toBe(true);
    expect(AUTO_NAME_RE.test("My pocket")).toBe(false);
    expect(AUTO_NAME_RE.test("Pocket")).toBe(false);
    expect(AUTO_NAME_RE.test("Roughing pass 2")).toBe(false);
  });
});

describe("machine lists match what the app can actually do", () => {
  /**
   * ORDER ONLY. These two pin the sequence of the two dropdowns a user actually
   * sees — nothing else. Sequence is the one fact about this table no type can
   * express: `satisfies Record<OpCombo, …>` makes the SET total at compile time,
   * so a missing or invented combo never reaches here.
   *
   * So do NOT add a length or totality assertion to these — no `toHaveLength`,
   * no "and that is all of them". That is exactly how this degenerates back into
   * the hand-written `ALL_COMBOS` list it replaced: a second copy of the set,
   * free to agree with a wrong table. It would look like an improvement.
   *
   * When a 12th combo arrives these fail, and they fail asking the right
   * question — where in the list does it appear, and on which machines? — which
   * is a judgement call the type cannot make. (#112 is the cautionary tale: two
   * tool orders diverged undetected because nothing pinned sequence, and the
   * fix would have moved Dimension and Measure eight places in silence.)
   */
  test("the mill dropdown lists its types in this order", () => {
    expect(opTypesFor("mill").map((t) => t.combo)).toEqual([
      "profile-outside",
      "profile-inside",
      // The third side of a profile sits with the other two.
      "profile-on",
      "pocket",
      "chamfer",
      "vcarve",
      "inlay",
      "engrave",
      "relief",
      "drill",
      "face",
      // After the types that make its hole. The dialog leaves it out while the switch
      // is off (test/threadToolpath.test.ts).
      "thread",
      // Last: a knife is a different tool in the collet, not another way to mill.
      "drag-knife",
    ]);
  });

  test("laser offers exactly the beam-capable types", () => {
    expect(opTypesFor("laser").map((t) => t.combo)).toEqual([
      "profile-outside",
      "profile-inside",
      "engrave",
      "score",
    ]);
  });

  test("a tufting gun lists fill first, then line", () => {
    // Fill first: a rug is mostly filled shapes, and a list is read top down.
    expect(opTypesFor("tufting").map((t) => t.combo)).toEqual(["tuft-fill", "tuft-line"]);
  });

  test("score is laser-only and facing is mill-only", () => {
    expect(OP_TYPE_BY_COMBO.score.machines).toEqual(["laser"]);
    expect(OP_TYPE_BY_COMBO.face.machines).toEqual(["mill"]);
  });

  test("a laser reads 'Cut', a mill reads 'Profile', for the same type", () => {
    const p = OP_TYPE_BY_COMBO["profile-outside"];
    expect(labelFor(p, "laser")).toMatch(/^Cut/);
    expect(labelFor(p, "mill")).toMatch(/^Profile/);
  });
});

describe("the blurbs' claims hold against the code", () => {
  test("no op claims to need a partner op — a relief owns both passes", () => {
    // The merged 3-D Relief writes its own roughing + finishing passes, so no
    // type has to say "pairs with …" anymore. If one grows a required pairing
    // again, this fails and someone has to decide whether the card should say
    // so — which is the point.
    expect(OP_TYPES.filter((t) => t.pairsWith).map((t) => t.combo)).toEqual([]);
  });

  /**
   * The picker's label read "3-D Relief (image)" for weeks after the same
   * operation learned to carve an imported STL, while the blurb two lines below
   * it already said both. A label is what someone reads first, so the narrower
   * half was the one doing the talking.
   *
   * Both halves must admit both sources, and the second source must really
   * exist: `heightfieldMeta` is what separates an imported model from a plain
   * greyscale picture, and `cam/reliefEncoding.ts` is what reads it.
   */
  test("the 3-D Relief label and blurb both admit it carves a model, not only an image", async () => {
    const relief = OP_TYPE_BY_COMBO.relief;
    for (const [what, text] of [
      ["label", relief.label],
      ["blurb", relief.blurb],
    ] as const) {
      expect(text, `the relief ${what} no longer mentions an image`).toMatch(/image/i);
      expect(text, `the relief ${what} no longer mentions a model`).toMatch(/model/i);
    }

    const { readFile } = await import("node:fs/promises");
    const encoding = await readFile(
      new URL("../src/cam/reliefEncoding.ts", import.meta.url),
      "utf8",
    );
    expect(
      encoding,
      "nothing reads heightfield metadata any more, so the 'model' half of the claim is stale",
    ).toContain("heightfieldMeta");
  });

  test("facing claims to need no geometry — and isValidFor accepts none", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const rect = new RectEntity({ x: 0, y: 0 }, { x: 50, y: 50 });
    doc.add(rect);
    expect(isValidFor(rect, "face")).toBe(false);
    expect(OP_TYPE_BY_COMBO.face.blurb).toMatch(/no geometry/i);
  });

  test("drill claims circles — and isValidFor accepts a circle, not a rect", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const circle = new CircleEntity({ x: 20, y: 20 }, 5);
    const rect = new RectEntity({ x: 0, y: 0 }, { x: 50, y: 50 });
    doc.add(circle);
    doc.add(rect);
    expect(isValidFor(circle, "drill")).toBe(true);
    expect(isValidFor(rect, "drill")).toBe(false);
    expect(OP_TYPE_BY_COMBO.drill.blurb).toMatch(/circle/i);
  });

  test("chamfer and v-carve claim to need a V-bit — and the emitter refuses without one", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const rect = new RectEntity({ x: 10, y: 10 }, { x: 60, y: 60 });
    doc.add(rect);
    const base: CAMOperation = {
      id: "o1",
      name: "x",
      type: "chamfer",
      entityIds: [rect.id],
      side: "outside",
      toolType: "end-mill", // deliberately NOT a v-bit
      toolNumber: 1,
      diameter: 6,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -2,
      stepdown: 1,
      stepover: 0.4,
      chamferWidth: 2,
    };
    expect(generateGCode([base], doc)).toMatch(/chamfer requires a V-bit/i);
    expect(OP_TYPE_BY_COMBO.chamfer.blurb).toMatch(/V-bit/);

    const vc = { ...base, id: "o2", type: "vcarve" as const };
    expect(generateGCode([vc], doc)).toMatch(/[Vv].?carve requires a V-bit|requires a V-bit/i);
    expect(OP_TYPE_BY_COMBO.vcarve.blurb).toMatch(/V-bit/);
  });
});

describe("what a laser document is told", () => {
  /**
   * The blurbs are claims, and on a beam machine two of them were claims about
   * a machine the user does not have: "Cuts around a shape with THE TOOL on the
   * outside of the line" under a heading that reads "Cut (outside)", in a dialog
   * whose only fields are Power, Passes, Kerf and Air assist. Engrave led with
   * "at a fixed depth", and a laser document has no depth field at all.
   *
   * `laserLabel` already existed for exactly this split; the blurb had no
   * counterpart, so one string had to serve both machines and served the mill.
   */
  const MILL_ONLY = /\bthe tool\b|\bspindle\b|\bend[- ]mill\b|\bstepdown\b|\bdepth\b|\bV-bit\b/i;

  for (const info of opTypesFor("laser")) {
    test(`${info.combo}: the laser blurb promises nothing a laser cannot do`, () => {
      expect(blurbFor(info, "laser")).not.toMatch(MILL_ONLY);
    });
  }

  test("a mill still gets the mill wording", () => {
    const outside = OP_TYPE_BY_COMBO["profile-outside"];
    expect(blurbFor(outside, "mill")).toMatch(/the tool/);
    expect(blurbFor(outside, "laser")).not.toMatch(/the tool/);
  });

  test("a type with no laser wording falls back to the shared blurb", () => {
    // Score is laser-only and reads correctly already, so it carries no override.
    const score = OP_TYPE_BY_COMBO.score;
    expect(blurbFor(score, "laser")).toBe(score.blurb);
  });
});
