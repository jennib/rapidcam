// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { LineEntity, RectEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/**
 * A slot cut into a part's EDGE — the cross-lap of an X stand, the slot of a
 * tab-and-slot joint — is cut by the part's OUTSIDE profile. Its floor corners
 * are the part's concave corners, and a round cutter leaves them filleted, so
 * the mating square-ended part stops short of the floor.
 *
 * The emitter has relieved those corners since 5e1fbb36 (`dogboneSide`
 * "outside"), and the dialog's save path writes `cornerStyle` for every profile
 * but on-the-line. The camBar split (2da114a7) put the old inside-only rule back
 * on the row's VISIBILITY, so the control vanished for exactly this cut: found by
 * the v3 benchmark's job 9, an imported cross-lap plan that could not be given
 * dogbones. The outside branch had no test of its own either.
 *
 * Geometry is job 9's piece A: 300 × 200, an 18 × 100 slot down from the top,
 * offset 20 mm onto the stock. ⌀3 cutter.
 */

const OX = 20;
const OY = 20;
const R = 1.5;
/** Slot floor corners of the PART (the true sharp corners the relief must reach). */
const FLOOR_LEFT = { x: OX + 141, y: OY + 100 };
const FLOOR_RIGHT = { x: OX + 159, y: OY + 100 };

function pieceA(doc: CADDocument): string[] {
  const p = [
    { x: 0, y: 0 },
    { x: 300, y: 0 },
    { x: 300, y: 200 },
    { x: 159, y: 200 },
    { x: 159, y: 100 },
    { x: 141, y: 100 },
    { x: 141, y: 200 },
    { x: 0, y: 200 },
  ].map((q) => ({ x: q.x + OX, y: q.y + OY }));
  return p.map((a, i) => doc.add(new LineEntity(a, p[(i + 1) % p.length])).id);
}

function outsideProfile(ids: string[], cornerStyle?: "none" | "dogbone"): CAMOperation {
  return {
    id: "op",
    name: "cut out",
    type: "profile",
    side: "outside",
    entityIds: ids,
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 2 * R,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -6,
    stepdown: 3,
    stepover: 0.4,
    cornerStyle,
  };
}

/** Distinct XY points of every cutting move, rounded so passes collapse. */
const cutPoints = (code: string): Set<string> =>
  new Set(
    code
      .split("\n")
      .filter((l) => /^G[123] /.test(l) && /X/.test(l) && /Y/.test(l))
      .map((l) => {
        const x = parseFloat(l.match(/X(-?[\d.]+)/)![1]);
        const y = parseFloat(l.match(/Y(-?[\d.]+)/)![1]);
        return `${x.toFixed(3)},${y.toFixed(3)}`;
      }),
  );

const program = (cornerStyle: "none" | "dogbone"): string => {
  const doc = new CADDocument({ width: 340, height: 240 });
  return generateGCode([outsideProfile(pieceA(doc), cornerStyle)], doc);
};

describe("an outside profile's edge slot gets its floor corners relieved", () => {
  test("dog-bone adds exactly two points, one at each slot-floor corner, reaching the true corner", () => {
    const plain = cutPoints(program("none"));
    const dog = cutPoints(program("dogbone"));
    expect(plain.size).toBeGreaterThan(0);

    const added = [...dog].filter((k) => !plain.has(k)).map((k) => {
      const [x, y] = k.split(",").map(Number);
      return { x, y };
    });
    // Only the slot's floor is concave on this part. The four outer corners and
    // the slot's two top corners are convex: the cutter rolls round them, and a
    // spur there would bite a notch out of the part.
    expect(added).toHaveLength(2);

    for (const corner of [FLOOR_LEFT, FLOOR_RIGHT]) {
      const spur = added.find((p) => Math.hypot(p.x - corner.x, p.y - corner.y) < 2 * R);
      expect(spur, `no relief near (${corner.x}, ${corner.y})`).toBeDefined();
      // The cutter's edge reaches the sharp corner: centre exactly one radius away.
      expect(Math.hypot(spur!.x - corner.x, spur!.y - corner.y)).toBeCloseTo(R, 2);
      // And from inside the slot (above the floor, between the walls), never into the part.
      expect(spur!.y).toBeGreaterThan(corner.y);
    }
  });

  /**
   * The preview rasterises the cut on its own (`stockRasterizer.ts` is the
   * emitter's pair), so it needs its own check — and a COUNT of carved cells is
   * not one: relieving the wrong corners (the waste side of the outer corners)
   * also carves more, and passed. This samples the slot-floor corner itself.
   */
  test("the 3-D preview clears the slot-floor corner, and only with the relief on", () => {
    /** True when the cell under `p` was cut below the stock's top. */
    const carvedAt = (cornerStyle: "none" | "dogbone", p: { x: number; y: number }): boolean => {
      const doc = new CADDocument({ width: 340, height: 240 });
      const hm = rasterizeStock([outsideProfile(pieceA(doc), cornerStyle)], doc);
      const cell = hm.cellMM ?? 1;
      const gx = Math.round(p.x / cell - (hm.offX ?? 0));
      const gy = Math.round(p.y / cell - (hm.offY ?? 0));
      return hm.data[gy * hm.gridW + gx] < hm.stockT - 1;
    };
    for (const c of [FLOOR_LEFT, FLOOR_RIGHT]) {
      const inward = c === FLOOR_LEFT ? 1 : -1;
      // 0.3 mm into the slot from the floor corner: 1.70 mm from the plain
      // path's corner (the fillet keeps it), 1.08 mm from the spur (cleared).
      const corner = { x: c.x + 0.3 * inward, y: c.y + 0.3 };
      expect(carvedAt("none", corner), "plain leaves the fillet").toBe(false);
      expect(carvedAt("dogbone", corner), "relief clears the corner").toBe(true);
      // Positive control, so a sampler that reads the wrong cell can't pass:
      // the cutter's own path up the slot wall is carved either way.
      const wall = { x: c.x + 1.5 * inward, y: c.y + 50 };
      expect(carvedAt("none", wall), "the wall pass").toBe(true);
    }
  });
});

describe("the toolpath dialog offers it where a maker cuts an edge slot", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
  });
  afterEach(() => {
    closeAllModals();
    document.body.innerHTML = "";
  });

  function openAddToolpath(doc: CADDocument): HTMLElement {
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    const add = [...host.querySelectorAll<HTMLButtonElement>("button.cam-add-btn")].find((b) =>
      b.textContent?.includes("Add Toolpath"),
    );
    if (!add) throw new Error("no '+ Add Toolpath' button");
    add.click();
    const dialog = document.querySelector<HTMLElement>(".tp-dialog");
    if (!dialog) throw new Error("dialog did not open");
    return dialog;
  }
  const millDoc = (): CADDocument => {
    const doc = new CADDocument({ width: 300, height: 200 }, "mm");
    doc.stockThickness = 18;
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 })).selected = true;
    return doc;
  };
  const cornerRow = (dialog: HTMLElement): HTMLElement => {
    const found = [...dialog.querySelectorAll<HTMLElement>(".tp-field")].find((f) =>
      f.querySelector("label")?.textContent?.startsWith("Corner overcut"),
    );
    if (!found) throw new Error("no Corner overcut row");
    return found;
  };
  const shown = (el: HTMLElement) => el.style.display !== "none";
  const selectType = (dialog: HTMLElement, combo: string) => {
    const sel = dialog.querySelector<HTMLSelectElement>('[data-testid="op-type-select"]')!;
    sel.value = combo;
    sel.dispatchEvent(new Event("change"));
  };

  test("shown for outside and inside profiles and pockets; not on the line, drill or v-carve", () => {
    const dialog = openAddToolpath(millDoc());
    // Fresh open: the default type is the outside profile, the case that was lost.
    expect(shown(cornerRow(dialog))).toBe(true);
    for (const combo of ["profile-inside", "pocket", "profile-outside"]) {
      selectType(dialog, combo);
      expect(shown(cornerRow(dialog)), combo).toBe(true);
    }
    // On the line the notch has no side to go to; the save path drops it there too.
    for (const combo of ["profile-on", "drill", "vcarve"]) {
      selectType(dialog, combo);
      expect(shown(cornerRow(dialog)), combo).toBe(false);
    }
  });

  test("Dog-bone chosen on an outside profile is saved on the toolpath", () => {
    const doc = millDoc();
    const dialog = openAddToolpath(doc);
    const sel = cornerRow(dialog).querySelector("select") as HTMLSelectElement;
    sel.value = "dogbone";
    sel.dispatchEvent(new Event("change"));
    (dialog.querySelector(".tp-apply-btn") as HTMLButtonElement).click();

    expect(doc.operations).toHaveLength(1);
    expect(doc.operations[0].type).toBe("profile");
    expect(doc.operations[0].side).toBe("outside");
    expect(doc.operations[0].cornerStyle).toBe("dogbone");
  });
});
