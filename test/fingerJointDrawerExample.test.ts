/**
 * The bundled kitchen drawer (examples/finger-joint-drawer.rcam), FOLDED UP.
 *
 * Same audit as the tutorial tray in fingerJointBox.test.ts, run on the shipped
 * file rather than a hand-built one: each panel's drawn outline is mapped into
 * 3D as a slab of stock thickness, and every sampled point near the box's
 * twelve edges — where the joints are — must belong to exactly one panel
 * inside the shell and to none outside it.
 *
 * The drawer is laid out differently from the tray (walls stacked in a column
 * beside the bottom, not hinged round it), so the fold mapping is its own, and
 * a wrong edge in the builder's joint table shows up here as a collision.
 *
 * Allowance and dog-bone relief are DELIBERATE gaps (a hole in the shell by
 * design), so the audit zeroes the allowance and squares the corners, exactly
 * as the tray test does. What is checked is that the eight joints compose.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkMachinability } from "../src/cam/machinability";
import type { Vec2 } from "../src/core/vec2";
import { applyFile } from "../src/io/fileio";
import { builtinContext, CADDocument } from "../src/model/document";
import type { RectEntity } from "../src/model/entities";
import { evaluateAll } from "../src/model/variables";
import { solve } from "../src/solver/solver";

const IN = 25.4;

function load(): CADDocument {
  const f = JSON.parse(readFileSync("examples/finger-joint-drawer.rcam", "utf8"));
  const doc = new CADDocument({ width: 10, height: 10 }, "mm");
  applyFile(doc, f);
  solve(doc);
  doc.syncJoints();
  return doc;
}

function inPoly(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Box coordinates: X across the drawer (0..W), Y front to back (0..D), Z up
 * (0..H). Every wall is drawn with its bottom edge on the drawer bottom; the
 * front and back run left to right, the sides front to back.
 */
function fold(doc: CADDocument) {
  const get = (id: string) => doc.entities.find((e) => e.id === id) as RectEntity;
  const bottom = get("ent-bottom");
  const front = get("ent-front");
  const back = get("ent-back");
  const left = get("ent-left");
  const right = get("ent-right");
  const o = (r: RectEntity) => r.corners()[0];
  const size = (r: RectEntity) => {
    const c = r.corners();
    return { w: c[1].x - c[0].x, h: c[3].y - c[0].y };
  };
  const W = size(bottom).w;
  const D = size(bottom).h;
  const H = size(front).h;
  const T = doc.stockThickness;
  const slab = (c: number, lo: number) => c >= lo && c <= lo + T;
  const at = (r: RectEntity, u: number, v: number): Vec2 => ({ x: o(r).x + u, y: o(r).y + v });
  const panels = [
    { name: "bottom", poly: bottom.outlinePoints(), uv: (x: number, y: number, z: number) => (slab(z, 0) ? at(bottom, x, y) : null) },
    { name: "front", poly: front.outlinePoints(), uv: (x: number, y: number, z: number) => (slab(y, 0) ? at(front, x, z) : null) },
    { name: "back", poly: back.outlinePoints(), uv: (x: number, y: number, z: number) => (slab(y, D - T) ? at(back, x, z) : null) },
    { name: "left", poly: left.outlinePoints(), uv: (x: number, y: number, z: number) => (slab(x, 0) ? at(left, y, z) : null) },
    { name: "right", poly: right.outlinePoints(), uv: (x: number, y: number, z: number) => (slab(x, W - T) ? at(right, y, z) : null) },
  ];
  return { W, D, H, T, panels };
}

/** Sample bands 2T wide along each of the box's 12 edges; return mis-owned points. */
function audit(doc: CADDocument, h = 2) {
  const { W, D, H, T, panels } = fold(doc);
  const M = 2 * T;
  const bad: { at: number[]; owners: string[]; want: number }[] = [];
  let shell = 0;
  const check = (x: number, y: number, z: number) => {
    const inShell = z < T || x < T || x > W - T || y < T || y > D - T;
    const owners = panels.filter((p) => {
      const uv = p.uv(x, y, z);
      return uv !== null && inPoly(uv, p.poly);
    });
    const want = inShell ? 1 : 0;
    if (inShell) shell++;
    if (owners.length !== want && bad.length < 20)
      bad.push({ at: [x, y, z].map((n) => +n.toFixed(2)), owners: owners.map((p) => p.name), want });
  };
  // Offsets keep samples off comb boundaries, which fall on round numbers.
  const off = 0.37;
  const span = (lo: number, hi: number) => {
    const out: number[] = [];
    for (let v = lo + off; v < hi; v += h) out.push(v);
    return out;
  };
  const near = (lo: number, hi: number) => [...span(lo, Math.min(lo + M, hi)), ...span(Math.max(hi - M, lo), hi)];
  // Edges along X (four of them: y and z at an extreme), along Y, along Z.
  for (const x of span(0, W)) for (const y of near(0, D)) for (const z of near(0, H)) check(x, y, z);
  for (const y of span(0, D)) for (const x of near(0, W)) for (const z of near(0, H)) check(x, y, z);
  for (const z of span(0, H)) for (const x of near(0, W)) for (const y of near(0, D)) check(x, y, z);
  return { bad, shell };
}

/** The audit's geometry: no clearance, square corners (see the file comment). */
function squared(doc: CADDocument) {
  for (const j of doc.fingerJoints) {
    j.allowance = 0;
    j.fillet = "none";
  }
  doc.syncJoints();
  return doc;
}

describe("the bundled finger-jointed drawer", () => {
  it("is the box its notes say: 21½ × 21 × 5 in, from ½ in stock", () => {
    const { W, D, H, T } = fold(load());
    expect([W / IN, D / IN, H / IN, T / IN].map((n) => +n.toFixed(4))).toEqual([21.5, 21, 5, 0.5]);
  });

  it("builds all eight joints", () => {
    const doc = load();
    expect(doc.fingerJoints).toHaveLength(8);
    expect([...doc.fingerJointProblems]).toEqual([]);
  });

  it("folds up: every point near an edge belongs to exactly one panel", () => {
    const { bad, shell } = audit(squared(load()));
    expect(shell).toBeGreaterThan(50_000); // the sample really covered the joints
    expect(bad).toEqual([]);
  });

  it("CONTROL: one bottom joint with its sides swapped collides", () => {
    const doc = squared(load());
    const j = doc.fingerJoints.find((x) => x.id === "fj-front-bottom")!;
    [j.a, j.b] = [j.b, j.a];
    doc.syncJoints();
    expect(audit(doc).bad.length).toBeGreaterThan(0);
  });

  it("still folds up after the drawer is resized (the joints are live)", () => {
    const doc = load();
    for (const [name, inches] of [
      ["boxW", 15],
      ["boxH", 7],
    ] as const) {
      const v = doc.variables.find((x) => x.name === name)!;
      v.expr = String(inches);
    }
    evaluateAll(doc.variables, doc.dimensions, doc.displayUnit, builtinContext(doc), doc.operations);
    solve(doc);
    doc.syncJoints();
    const { W, H } = fold(doc);
    expect([+(W / IN).toFixed(3), +(H / IN).toFixed(3)]).toEqual([15, 7]);
    expect([...doc.fingerJointProblems]).toEqual([]);
    expect(audit(squared(doc)).bad).toEqual([]);
    // And the walls moved with it: no part overlaps another on the sheet.
    const boxes = doc.entities.map((e) => e.bounds());
    for (let i = 0; i < boxes.length; i++)
      for (let k = i + 1; k < boxes.length; k++) {
        const a = boxes[i];
        const b = boxes[k];
        const apart = a.max.x < b.min.x || b.max.x < a.min.x || a.max.y < b.min.y || b.max.y < a.min.y;
        expect(apart, `${doc.entities[i].name} vs ${doc.entities[k].name}`).toBe(true);
      }
  });

  it("opens with a clean pre-flight (no findings) for its ¼ in cutter", () => {
    // ½ in stock and a ¼ in bit make every joint dimension an exact multiple
    // of the cutter radius. That once made the reach check report 0.01 mm
    // offset slivers running the length of a panel edge as 12 "feature regions
    // the tool can't reach" — on a file that cuts cleanly.
    const findings = checkMachinability(load());
    expect(findings.map((f) => `${f.code}: ${f.message}`)).toEqual([]);
  });
});
