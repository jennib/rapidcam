/**
 * SplineTool — clicking the points a curve must pass through (#262).
 *
 * The interaction is the polyline tool's, so most of what is worth pinning is
 * the two places it deliberately differs:
 *
 *  - the fields take an absolute X and Y, not a length and an angle, because
 *    this tool exists for people who already have coordinates;
 *  - what it commits is a FITTED curve, so the handles are computed and the
 *    shape re-fairs when a point moves. A tool that built an ordinary drawn
 *    curve would look identical the moment it was created and diverge the
 *    first time anybody touched it.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolyBezierEntity } from "../src/model/entities";
import { SnapEngine } from "../src/input/snapping";
import { SplineTool } from "../src/tools/splineTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import type { Vec2 } from "../src/core/vec2";

interface Harness {
  ctx: ToolContext;
  type(x: string, y: string): boolean | undefined;
  emptyBackspace(): void;
  fieldsOpen(): boolean;
}

function makeCtx(doc: CADDocument): Harness {
  let onCommit: ((raws: string[]) => boolean | undefined) | null = null;
  let onEmptyBackspace: (() => void) | null = null;
  return {
    ctx: {
      doc,
      view: {
        scale: 1,
        toWorldLen: (px: number) => px,
        visibleWorldBounds: () => ({ min: { x: 0, y: 0 }, max: { x: 200, y: 200 } }),
      } as unknown as ToolContext["view"],
      requestRender() {},
      solve() {},
      pushHistory() {},
      openDimEditor() {},
      currentDof: () => 0,
      openTypeToDraw(_pos, _fields, handlers) {
        onCommit = handlers.onCommit;
        onEmptyBackspace = handlers.onEmptyBackspace ?? null;
      },
      activateTool() {},
      closeTypeToDraw() {
        onCommit = null;
        onEmptyBackspace = null;
      },
      notify() {},
      setHint() {},
      snap: new SnapEngine(),
    },
    fieldsOpen: () => onCommit !== null,
    emptyBackspace: () => {
      if (!onEmptyBackspace) throw new Error("no Backspace hook is armed");
      onEmptyBackspace();
    },
    type(x, y) {
      if (!onCommit) throw new Error("no Type to Draw field is open");
      return onCommit([x, y]);
    },
  };
}

const evt = (pos: Vec2): ToolPointerEvent => ({
  world: pos,
  worldRaw: pos,
  screen: pos,
  snap: null,
  button: 0,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
});

const click = (t: SplineTool, h: Harness, p: Vec2) => t.onPointerDown(evt(p), h.ctx);
const press = (t: SplineTool, h: Harness, key: string) =>
  t.onKeyDown({ key } as KeyboardEvent, h.ctx);

const only = (doc: CADDocument): PolyBezierEntity => {
  const found = doc.entities.filter((e): e is PolyBezierEntity => e instanceof PolyBezierEntity);
  expect(found).toHaveLength(1);
  return found[0];
};

describe("what it builds", () => {
  it("commits a FITTED curve through the clicked points", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    const pts = [
      { x: 0, y: 0 },
      { x: 40, y: 50 },
      { x: 90, y: 20 },
      { x: 140, y: 60 },
    ];
    for (const p of pts) click(t, h, p);
    press(t, h, "Enter");

    const e = only(doc);
    expect(e.fit, "committed a hand-drawn curve, not a fitted one").toBe(true);
    expect(e.knotPoints()).toEqual(pts);
    expect(e.closed).toBe(false);
  });

  it("produces a curve, not the polyline the points would make on their own", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    // A V: any curve through these bulges away from the two straight legs.
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 50, y: 50 });
    click(t, h, { x: 100, y: 0 });
    press(t, h, "Enter");

    const out = only(doc).outlinePoints(0.01);
    // Somewhere along it the curve must leave the straight legs behind.
    const offLeg = out.filter((p) => p.x > 5 && p.x < 45).map((p) => p.y - p.x);
    expect(Math.max(...offLeg)).toBeGreaterThan(1);
  });

  it("closes when the first point is clicked again", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 60, y: 0 });
    click(t, h, { x: 30, y: 50 });
    click(t, h, { x: 0, y: 0 });

    const e = only(doc);
    expect(e.closed).toBe(true);
    expect(e.nodes).toHaveLength(3); // no duplicate point where it closed
    expect(e.segmentCount()).toBe(3);
  });

  it("refuses a one-point curve", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    click(t, h, { x: 10, y: 10 });
    press(t, h, "Enter");
    expect(doc.entities.filter((e) => e instanceof PolyBezierEntity)).toHaveLength(0);
  });

  it("Backspace steps back a point; Escape leaves nothing", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 40, y: 10 });
    click(t, h, { x: 80, y: 0 });
    press(t, h, "Backspace");
    press(t, h, "Enter");
    expect(only(doc).nodes).toHaveLength(2);

    click(t, h, { x: 0, y: 90 });
    click(t, h, { x: 40, y: 90 });
    press(t, h, "Escape");
    expect(doc.entities.filter((e) => e instanceof PolyBezierEntity)).toHaveLength(1);
  });
});

describe("typed input is coordinates, not a length and a bearing", () => {
  it("arms on ACTIVATION, so the first point can be typed", () => {
    // Unlike every other drawing tool: an absolute X/Y needs no anchor, so
    // there is nothing to click first.
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    expect(h.fieldsOpen()).toBe(false);
    t.onActivate(h.ctx);
    expect(h.fieldsOpen()).toBe(true);
  });

  it("places points at the coordinates given", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    t.onActivate(h.ctx);
    h.type("0", "0");
    h.type("45", "30");
    h.type("90", "5");
    h.type("", ""); // Enter on empty finishes

    expect(only(doc).knotPoints()).toEqual([
      { x: 0, y: 0 },
      { x: 45, y: 30 },
      { x: 90, y: 5 },
    ]);
  });

  it("takes one coordinate typed and the other from the cursor", () => {
    // A half-filled pair is useful: "level with that one, wherever I point".
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    t.onActivate(h.ctx);
    h.type("10", "10");
    t.onPointerMove(evt({ x: 77, y: 55 }), h.ctx);
    h.type("", "40"); // Y only
    h.type("", "");

    const knots = only(doc).knotPoints();
    expect(knots[1].x).toBeCloseTo(77, 9);
    expect(knots[1].y).toBeCloseTo(40, 9);
  });

  it("Backspace on empty fields steps back a point", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const t = new SplineTool();
    t.onActivate(h.ctx);
    h.type("0", "0");
    h.type("30", "20");
    h.type("60", "0");
    h.emptyBackspace();
    h.type("", "");
    expect(only(doc).nodes).toHaveLength(2);
  });
});

describe("joining to what is already there", () => {
  it("constrains a point snapped onto another entity", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = makeCtx(doc);
    const line = new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 });
    doc.add(line);

    const t = new SplineTool();
    t.onPointerDown(
      {
        ...evt({ x: 40, y: 0 }),
        snap: { pos: { x: 40, y: 0 }, kind: "endpoint", entityId: line.id, key: "b" },
      },
      h.ctx,
    );
    click(t, h, { x: 80, y: 30 });
    click(t, h, { x: 120, y: 10 });
    press(t, h, "Enter");

    const e = only(doc);
    const coincident = doc.constraints.filter((c) => c.type === "coincident");
    expect(coincident).toHaveLength(1);
    const keys = coincident[0].points.map((p) => `${p.entityId}:${p.key}`);
    expect(keys).toContain(`${line.id}:b`);
    expect(keys).toContain(`${e.id}:n${e.nodes[0].id}`);
  });
});
