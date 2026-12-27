// @vitest-environment happy-dom
/**
 * Finger joints that used to draw and post parts that could not go together, or could
 * not hold together, with nothing said: a finger more on one board than the other has
 * slots, a joint out through the far side of its board, a finger cut off at the root by
 * its own reliefs, and a toolpath on the wrong side of the line. And the form, which
 * changed a size it only had to show.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkMachinability } from "../src/cam/machinability";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { formatLengthFine, parseLength } from "../src/core/units";
import { jointParts } from "../src/generators/jointCutOut";
import { setLocaleSetting, SUPPORTED_LOCALES } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RectEntity } from "../src/model/entities";
import { defaultJointSettings, type FingerJointSettings } from "../src/model/fingerJoint";
import { outlineCrosses } from "../src/model/outlineCrossing";
import { FingerJointPanel } from "../src/ui/fingerJointPanel";
import { jointReasonText, lintMessage } from "../src/ui/lintMessages";

type Size = [w: number, h: number];

/** Boards in a row, each joined to the next, right side to left. */
function row(sizes: Size[], settings: Partial<FingerJointSettings> = {}) {
  const doc = new CADDocument({ width: 600, height: 400 }, "mm");
  doc.stockThickness = 6;
  let x = 0;
  const parts = sizes.map(([w, h]) => {
    const r = doc.add(new RectEntity({ x, y: 0 }, { x: x + w, y: h })) as RectEntity;
    x += w + 20;
    return r;
  });
  for (let i = 0; i + 1 < parts.length; i++)
    doc.fingerJoints.push({
      id: `fj${i}`,
      ...defaultJointSettings("mm", 6),
      ...settings,
      a: { entityId: parts[i].id, edgeKey: "mid_r" },
      b: { entityId: parts[i + 1].id, edgeKey: "mid_l" },
    });
  doc.syncJoints();
  return { doc, parts };
}

const problems = (doc: CADDocument) => Object.fromEntries(doc.fingerJointProblems);
/** Fingers on a board's joint: each has two corners on the drawn line, `x`. */
const standing = (r: RectEntity, x: number) => {
  const on = r.outlineParts().filter((p) => p.kind === "line" && p.a.x === x && p.b.x === x);
  return on.length;
};

const profile = (entityIds: string[], over: Partial<CAMOperation> = {}): CAMOperation => ({
  ...(DEFAULTS as unknown as CAMOperation),
  id: "op",
  name: "My cut",
  type: "profile",
  side: "outside",
  entityIds,
  diameter: 3,
  depth: -6,
  toolNumber: 1,
  ...over,
});

afterEach(() => setLocaleSetting("en"));

describe("both boards have the same number", () => {
  // 102 mm is just enough for seven 6 mm fingers; half a micron less is not.
  it.each([
    [102, 101.9995],
    [101.9995, 102],
    [102.0004, 101.9998],
  ])("%s mm against %s mm", (la, lb) => {
    const { doc, parts } = row([
      [40, la],
      [40, lb],
    ]);
    expect(problems(doc)).toEqual({});
    const fingers = standing(parts[0], 40);
    // Lands between and beside the slots: one more than there are slots.
    expect([fingers, standing(parts[1], 60)]).toEqual([7, 8]);
  });

  it("CONTROL: boards that are both that much shorter have six", () => {
    const { parts } = row([
      [40, 101.9995],
      [40, 101.9995],
    ]);
    expect([standing(parts[0], 40), standing(parts[1], 60)]).toEqual([6, 7]);
  });
});

describe("a joint its board has no room for", () => {
  it("is not drawn when it comes out through the far side", () => {
    const { doc, parts } = row([
      [5, 100],
      [40, 100],
    ]);
    expect(problems(doc)).toEqual({ fj0: "cuts-through" });
    expect(parts.map((p) => p.edgeJoints.size)).toEqual([0, 0]);
  });

  it("nor when it takes the whole board, to the last micron", () => {
    expect(problems(row([[6, 100], [40, 100]]).doc)).toEqual({ fj0: "cuts-through" });
  });

  it("CONTROL: a board a little wider than its reliefs reach has its joint", () => {
    // 6 mm deep, and a 1.6 mm dog-bone goes 0.47 mm past that.
    expect(problems(row([[6.5, 100], [40, 100]]).doc)).toEqual({});
  });

  it("two joints that meet in the middle: the first stays, and the last fits again", () => {
    const { doc, parts } = row([
      [40, 100],
      [10, 100],
      [40, 100],
    ]);
    // Six in from each side of a 10 mm board.
    expect(problems(doc)).toEqual({ fj1: "cuts-through" });
    expect(parts.map((p) => p.edgeJoints.size)).toEqual([1, 1, 0]);
    parts[1].p1 = { x: 80, y: 100 };
    doc.syncJoints();
    expect(problems(doc)).toEqual({});
    expect(parts.map((p) => p.edgeJoints.size)).toEqual([1, 2, 1]);
  });

  it("says so at export and on the drawing, in every language", () => {
    const { doc } = row([
      [5, 100],
      [40, 100],
    ]);
    const [f] = checkMachinability(doc);
    expect(f.message).toContain("far side of a part");
    const said = SUPPORTED_LOCALES.map(({ id: l }) => {
      setLocaleSetting(l);
      return [jointReasonText(doc, doc.fingerJoints[0]), lintMessage(f)];
    });
    for (const text of said.flat()) expect(text).not.toMatch(/cuts-through|fingerJoint\.|\{/);
    expect(new Set(said.map(([t]) => t)).size).toBe(SUPPORTED_LOCALES.length);
  });

  it("leaves a shape that was drawn across itself to its owner", () => {
    const { doc, parts } = row([
      [40, 100],
      [40, 100],
    ]);
    const bow = new PolylineEntity(
      [
        { x: 200, y: 0 },
        { x: 240, y: 0 },
        { x: 200, y: 100 },
        { x: 240, y: 100 },
      ],
      true,
    );
    doc.add(bow);
    const across = Math.hypot(40, 0);
    doc.fingerJoints[0].b = { entityId: bow.id, edgeKey: `mid_${bow.vertexIds[0]}` };
    parts[0].p1 = { x: 40, y: across };
    doc.syncJoints();
    expect(problems(doc)).toEqual({});
  });
});

describe("an outline that runs into itself", () => {
  const ring = (...p: [number, number][]) =>
    outlineCrosses(
      p.map(([x, y], i) => {
        const [nx, ny] = p[(i + 1) % p.length];
        return { kind: "line", a: { x, y }, b: { x: nx, y: ny } };
      }),
    );
  it.each([
    ["a square", false, [[0, 0], [10, 0], [10, 10], [0, 10]]],
    ["a U", false, [[0, 0], [10, 0], [10, 10], [7, 10], [7, 3], [3, 3], [3, 10], [0, 10]]],
    ["a bow tie", true, [[0, 0], [10, 0], [0, 10], [10, 10]]],
    ["a notch to the far side", true, [[0, 0], [10, 0], [10, 10], [7, 10], [7, 0], [3, 0], [3, 10], [0, 10]]],
    ["a line back over itself", true, [[0, 0], [10, 0], [10, 10], [10, 5], [0, 5]]],
  ] as [string, boolean, [number, number][]][])("%s: %s", (_, crosses, pts) => {
    expect(ring(...pts)).toBe(crosses);
  });
});

describe("reliefs that meet inside a finger", () => {
  const joint = (w: number, over: Partial<FingerJointSettings>) =>
    problems(
      row(
        [
          [40, 100],
          [40, 100],
        ],
        { fingerW: w, gapW: w, borderW: 6, allowance: 0, filletR: 1.6, ...over },
      ).doc,
    );

  it("cut it off, so the joint is not drawn", () => {
    expect(joint(3.2, { fillet: "tbone-finger" })).toEqual({ fj0: "fillet-too-big" });
    expect(joint(3, { fillet: "tbone-finger" })).toEqual({ fj0: "fillet-too-big" });
  });

  it("CONTROL: with something between them, or cut the other way, it is", () => {
    expect(joint(3.4, { fillet: "tbone-finger" })).toEqual({});
    expect(joint(3.2, { fillet: "tbone-base", filletR: 0.8 })).toEqual({});
    expect(joint(3.2, { fillet: "tbone-finger", filletR: 0.8 })).toEqual({});
  });

  it("counts the clearance, which makes the finger narrower", () => {
    expect(joint(3.4, { fillet: "tbone-finger", allowance: 0.4 })).toEqual({ fj0: "fillet-too-big" });
  });

  it("whichever way the joint is turned", () => {
    const { doc } = row(
      [
        [40, 100],
        [40, 100],
      ],
      { fingerW: 3, gapW: 8, borderW: 6, allowance: 0, fillet: "tbone-finger", filletR: 1.6 },
    );
    expect(problems(doc)).toEqual({ fj0: "fillet-too-big" });
    doc.fingerJoints[0].a.reversed = true;
    doc.fingerJoints[0].b.reversed = true;
    doc.syncJoints();
    expect(problems(doc)).toEqual({ fj0: "fillet-too-big" });
  });
});

describe("a toolpath on the wrong side of a jointed part", () => {
  const codes = (over: Partial<CAMOperation>) => {
    const { doc, parts } = row([
      [40, 100],
      [40, 100],
    ]);
    const op = profile(parts.map((p) => p.id), over);
    doc.operations.push(op);
    return { doc, found: checkMachinability(doc), uncut: jointParts(doc, ["fj0"])?.uncut.length };
  };

  it.each(["inside", "on"] as const)("%s: is questioned, and has not cut the parts out", (side) => {
    const { found, uncut } = codes({ side });
    expect(found.map((f) => f.code)).toContain("finger-joint-cut-on-wrong-side");
    expect(uncut).toBe(2);
    const said = SUPPORTED_LOCALES.map(({ id: l }) => {
      setLocaleSetting(l);
      return lintMessage(found[0]);
    });
    for (const text of said) expect(text).toContain("My cut");
    expect(new Set(said).size).toBe(SUPPORTED_LOCALES.length);
  });

  it("CONTROL: outside is not, and has", () => {
    const { found, uncut } = codes({});
    expect(found).toEqual([]);
    expect(uncut).toBe(0);
  });

  it("nor is a line scored along it, which cuts nothing out", () => {
    const { found, uncut } = codes({ side: "on", depth: -1 });
    expect(found).toEqual([]);
    expect(uncut).toBe(2);
  });
});

describe("the form's numbers", () => {
  let panel: FingerJointPanel | null = null;
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    panel?.close();
    panel = null;
  });

  function open(unit: "mm" | "in", settings: Partial<FingerJointSettings>) {
    const changes: FingerJointSettings[] = [];
    panel = new FingerJointPanel(
      {
        unit: () => unit,
        stockThickness: () => 6,
        fitAllowance: () => 0.1,
        onChange: (s) => changes.push(s),
        onAction: () => {},
      },
      { ...defaultJointSettings(unit, 6), ...settings },
    );
    const field = document.querySelector('[data-testid="fj-filletR"]') as HTMLInputElement;
    const enter = () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return { changes, field, enter };
  }

  it("show a 1/16 inch relief as what it is", () => {
    expect(open("in", {}).field.value).toBe("0.0625");
    panel?.close();
    expect(open("mm", { filletR: 1.625 }).field.value).toBe("1.625");
  });

  it("are not changed by Enter in a field nobody typed in", () => {
    // 1/32 in is 0.03125: shown to four places it is another size.
    const { changes, field, enter } = open("in", { filletR: 0.79375 });
    expect(parseLength(field.value, "in")).not.toBe(0.79375);
    enter();
    expect(changes).toEqual([]);
    // CONTROL: a typed one is taken.
    field.value = "1/16";
    enter();
    expect(changes.map((s) => s.filletR)).toEqual([1.5875]);
  });

  it("are no longer than they need to be", () => {
    expect([6, 0.1, 12.7, 3.175].map((mm) => formatLengthFine(mm, "mm"))).toEqual(["6.00", "0.10", "12.70", "3.175"]);
    expect([6.35, 0.127, 3.175, 1.5875].map((mm) => formatLengthFine(mm, "in"))).toEqual([
      "0.250",
      "0.005",
      "0.125",
      "0.0625",
    ]);
  });
});
