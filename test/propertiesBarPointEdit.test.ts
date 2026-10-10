// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import type { DocSnapshot } from "../src/model/document";
import { solve } from "../src/solver/solver";
import { PropertiesBar } from "../src/ui/propertiesBar";
import {
  buildReuleaux,
  pinReuleaux,
  type Reuleaux,
  sizeReuleaux,
  widthAt,
} from "./support/reuleaux";

/**
 * Typing a point's coordinate into the panel moves the point — and what it is
 * attached to comes with it.
 *
 * Driven in the app on a Reuleaux triangle: Ax = 50 on a sketch that was sized
 * but not placed moved it 7% of the way, and the field went on showing the typed
 * number. The edit set the point and ran a plain solve; the solver anchors every
 * variable where it stands when the solve STARTS — the edited point included, now
 * at its new spot — so a point joined to the rest of a rigid shape was pulled
 * back toward it, and the answer was the compromise. A big move did no better
 * (5%). The shape is rigid, so the only way to honour the number is to carry all
 * of it along.
 *
 * Asserted against the MODEL, since a field that shows the typed number is
 * precisely what the broken version also did.
 */

function mount(r: Reuleaux): { host: HTMLElement; history: (DocSnapshot | undefined)[] } {
  const history: (DocSnapshot | undefined)[] = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  new PropertiesBar(
    host,
    r.doc,
    (snap) => {
      history.push(snap);
    },
    () => solve(r.doc),
    () => {},
    () => true,
  );
  r.lines[0].selected = true;
  r.doc.emitChange();
  return { host, history };
}

function input(host: HTMLElement, label: string): HTMLInputElement {
  const row = [...host.querySelectorAll(".props-row")].find(
    (x) => x.querySelector("span")?.textContent?.trim() === label,
  );
  if (!row) throw new Error(`no "${label}" row`);
  return row.querySelector("input") as HTMLInputElement;
}

function typeInto(inp: HTMLInputElement, v: string): void {
  inp.value = v;
  inp.dispatchEvent(new Event("change"));
}

/**
 * Every corner and arc centre, flattened, so "the whole shape moved" is one
 * comparison. Read back THROUGH THE DOCUMENT by id: a refused edit rolls back with
 * `restore()`, which rebuilds the entities, so the objects the fixture holds are
 * the pre-rollback ones and would report the compromise that was thrown away.
 */
function outline(r: Reuleaux): number[] {
  const live = (id: string) => r.doc.entities.find((e) => e.id === id) as never as {
    a: { x: number; y: number };
    b: { x: number; y: number };
    center: { x: number; y: number };
    radius: number;
  };
  return [
    ...r.lines.flatMap((l) => [live(l.id).a.x, live(l.id).a.y, live(l.id).b.x, live(l.id).b.y]),
    ...r.arcs.flatMap((a) => [live(a.id).center.x, live(a.id).center.y, live(a.id).radius]),
  ];
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("a sized Reuleaux triangle that has not been placed", () => {
  function sized(): Reuleaux {
    const r = buildReuleaux();
    sizeReuleaux(r, 80);
    solve(r.doc);
    return r;
  }

  test("Ax carries the whole shape to the typed spot", () => {
    const r = sized();
    const before = outline(r);
    const { host } = mount(r);
    const shown = Number.parseFloat(input(host, "Ax").value);

    typeInto(input(host, "Ax"), (shown + 25).toFixed(2));

    const after = outline(r);
    // Every x coordinate moved by the full 25 and every y stayed put. The old
    // behaviour moved the base line's corner a few percent and bent the rest.
    r.lines.forEach((l, i) => {
      expect(l.a.x - before[i * 4]).toBeCloseTo(25, 2);
      expect(l.a.y - before[i * 4 + 1]).toBeCloseTo(0, 2);
      expect(l.b.x - before[i * 4 + 2]).toBeCloseTo(25, 2);
    });
    expect(after.length).toBe(before.length);
    // …and what it moved is still a constant-width curve of the same size.
    for (let d = 0; d < 180; d += 15) expect(widthAt(r, d)).toBeCloseTo(80, 2);
  });

  test("Ay does the same on the other axis", () => {
    const r = sized();
    const startA = { ...r.lines[0].a };
    const { host } = mount(r);
    const shown = Number.parseFloat(input(host, "Ay").value);

    typeInto(input(host, "Ay"), (shown - 12).toFixed(2));

    expect(r.lines[0].a.y - startA.y).toBeCloseTo(-12, 2);
    expect(r.lines[0].a.x - startA.x).toBeCloseTo(0, 2);
    for (let d = 0; d < 180; d += 15) expect(widthAt(r, d)).toBeCloseTo(80, 2);
  });

  test("the document keeps exactly the constraints it had", () => {
    // The point is held by a temporary pin for the length of the solve; if it
    // leaked, the sketch would be quietly fixed at wherever it was last typed.
    const r = sized();
    const constraints = r.doc.constraints.map((c) => c.id);
    const dims = r.doc.dimensions.map((d) => d.id);
    const { host } = mount(r);
    typeInto(input(host, "Ax"), (Number.parseFloat(input(host, "Ax").value) + 10).toFixed(2));
    expect(r.doc.constraints.map((c) => c.id)).toEqual(constraints);
    expect(r.doc.dimensions.map((d) => d.id)).toEqual(dims);
  });

  test("one undo step, and it restores the position the edit started from", () => {
    const r = sized();
    const startA = { ...r.lines[0].a };
    const { host, history } = mount(r);
    typeInto(input(host, "Ax"), (Number.parseFloat(input(host, "Ax").value) + 25).toFixed(2));

    expect(history).toHaveLength(1);
    const snap = history[0];
    expect(snap, "must hand over the pre-edit snapshot, not push the moved state").toBeDefined();
    r.doc.restore(snap as DocSnapshot);
    const restored = r.doc.entities.filter((e) => e.type === "line")[0] as unknown as {
      a: { x: number; y: number };
    };
    expect(restored.a.x).toBeCloseTo(startA.x, 3);
    expect(restored.a.y).toBeCloseTo(startA.y, 3);
  });
});

describe("a position the sketch cannot take", () => {
  test("a fully pinned Reuleaux refuses the move and changes nothing", () => {
    const r = buildReuleaux();
    sizeReuleaux(r, 80);
    pinReuleaux(r);
    solve(r.doc);
    const before = outline(r);
    const constraints = r.doc.constraints.length;
    const { host, history } = mount(r);

    typeInto(input(host, "Ax"), (Number.parseFloat(input(host, "Ax").value) + 25).toFixed(2));

    // Refused whole: not "moved 7% and bent" — the plain solve this replaced would
    // have left some compromise here and said nothing.
    expect(outline(r)).toEqual(before);
    expect(r.doc.constraints.length).toBe(constraints);
    expect(history, "a refused edit is not an undo step").toHaveLength(0);
    expect(solve(r.doc).converged).toBe(true);
  });
});
