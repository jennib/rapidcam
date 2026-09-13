import { describe, it, expect } from "vitest";
import { ROTATE_SNAP_DEG, dragRotation, rotationReadout, applyRotate } from "../src/core/transform";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/**
 * Holding Shift constrains a rotate drag to 15-degree steps, and the status bar
 * says how far it has turned.
 *
 * Neither existed. All three places a drag can rotate something computed
 * `atan2(...) - startAngle` and applied it raw, so the only way to land on 45
 * degrees was the properties bar's Apply Rotation field — and nothing on screen
 * said what angle the drag was at while you made it.
 *
 * 15 degrees is what Illustrator, Inkscape and LightBurn use for a Shift-rotate,
 * and it divides the angles people ask for by hand: 30, 45, 90. Free rotation
 * stays the default and Shift constrains it, rather than the reverse — a CAM
 * user placing a part on a sheet is usually nudging it to fit, and a tool that
 * could only stop at 15-degree steps would need a modifier to do the ordinary
 * thing.
 */

const DEG = Math.PI / 180;
const C = { x: 0, y: 0 };
/** A cursor `deg` around the origin, at any radius — only the direction matters. */
const at = (deg: number) => ({ x: Math.cos(deg * DEG) * 10, y: Math.sin(deg * DEG) * 10 });

describe("dragRotation", () => {
  it("is free when Shift is not held", () => {
    // The control for every snapping case below: without it, a function that
    // always snapped would satisfy them all.
    expect(dragRotation(0, C, at(37.4), false) / DEG).toBeCloseTo(37.4, 6);
    expect(dragRotation(0, C, at(1), false) / DEG).toBeCloseTo(1, 6);
  });

  it("snaps to the nearest 15 degrees when Shift is held", () => {
    expect(dragRotation(0, C, at(37.4), true) / DEG).toBeCloseTo(30, 6);
    expect(dragRotation(0, C, at(38), true) / DEG).toBeCloseTo(45, 6);
    expect(dragRotation(0, C, at(89), true) / DEG).toBeCloseTo(90, 6);
  });

  it("measures from where the drag began, not from the x axis", () => {
    // The corner handles start wherever the pointer went down; the rotate stem
    // starts pointing straight up. Both are the same call with a different
    // start angle, which is why it is a parameter.
    expect(dragRotation(90 * DEG, C, at(90), false)).toBeCloseTo(0, 9);
    expect(dragRotation(90 * DEG, C, at(135), false) / DEG).toBeCloseTo(45, 6);
  });

  it("snaps a near-quarter-turn exactly, which is what keeps a rectangle one", () => {
    // Not a restatement of the arithmetic. `applyRotate` keeps a RectEntity a
    // rectangle only at an exact multiple of 90 degrees — its tolerance is 1e-6
    // radians, or 0.00006 of a degree, which no mouse drag has ever hit. So
    // before snapping existed, dragging a rectangle "to 90" always turned it
    // into a polyline and lost its Width/Height fields.
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 }));
    const angle = dragRotation(0, C, at(88.3), true); // a hand-drag near a quarter turn

    applyRotate(doc.entities, 20, 10, angle, (oldE, newE) => {
      const i = doc.entities.findIndex((x) => x.id === oldE.id);
      if (i >= 0) doc.entities[i] = newE;
    });

    const r = doc.entities.find((e) => e.type === "rectangle") as RectEntity;
    expect(r, "a snapped quarter turn must leave it a rectangle").toBeTruthy();
    const b = r.bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(20, 6);
    expect(b.max.y - b.min.y).toBeCloseTo(40, 6);
  });

  it("the same drag WITHOUT Shift does not", () => {
    // The other half of the pair, and the behaviour that was there before.
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 }));
    applyRotate(doc.entities, 20, 10, dragRotation(0, C, at(88.3), false), (oldE, newE) => {
      const i = doc.entities.findIndex((x) => x.id === oldE.id);
      if (i >= 0) doc.entities[i] = newE;
    });
    expect(doc.entities.some((e) => e.type === "polyline")).toBe(true);
  });
});

describe("rotationReadout", () => {
  it("reads the short way round, so a small turn back is not 350 degrees", () => {
    expect(rotationReadout(-10 * DEG, false)).toContain("-10.00°");
    expect(rotationReadout(350 * DEG, false)).toContain("-10.00°");
  });

  it("teaches the modifier while it is not held, and reports it while it is", () => {
    // The idiom the drag-snap hint already uses: say what is happening, and how
    // to change it, at the moment it matters.
    expect(rotationReadout(30 * DEG, false)).toMatch(/hold Shift/i);
    expect(rotationReadout(30 * DEG, true)).not.toMatch(/hold Shift/i);
    expect(rotationReadout(30 * DEG, true)).toContain(`${ROTATE_SNAP_DEG}°`);
  });
});
