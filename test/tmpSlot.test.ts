import { appendFileSync } from "node:fs";
import { test } from "vitest";
import { CADDocument } from "../src/model/document";
import { ArcEntity, LineEntity, RectEntity } from "../src/model/entities";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { solve } from "../src/solver/solver";
const runSolveOn = (d: CADDocument) => { const r = solve(d) as unknown as Record<string, unknown>; return { dof: r.dof, st: r.status ?? r.converged }; };
function slot(doc: CADDocument, cx: number, cy: number, L: number, r: number) {
  const P = Math.PI / 2;
  const a1 = new ArcEntity({ x: cx - L / 2, y: cy }, r, P, -P), a2 = new ArcEntity({ x: cx + L / 2, y: cy }, r, -P, P);
  const t = new LineEntity({ x: cx - L / 2, y: cy + r }, { x: cx + L / 2, y: cy + r });
  const b = new LineEntity({ x: cx - L / 2, y: cy - r }, { x: cx + L / 2, y: cy - r });
  for (const e of [a1, a2, t, b]) doc.add(e);
  const coin = (x: string, k: string, y: string, l: string) => doc.addConstraint(makeConstraint("coincident", { points: [{ entityId: x, key: k }, { entityId: y, key: l }] }));
  coin(a1.id, "start", t.id, "a"); coin(a2.id, "end", t.id, "b"); coin(a1.id, "end", b.id, "a"); coin(a2.id, "start", b.id, "b");
  doc.addConstraint(makeConstraint("equal", { entities: [a1.id, a2.id] }));
  const tan = (l: LineEntity, k: string, a: ArcEntity, e: string) => doc.addConstraint(makeConstraint("tangent", { entities: [l.id, a.id], points: [{ entityId: l.id, key: k }, { entityId: a.id, key: e }] }));
  tan(t, "a", a1, "start"); tan(t, "b", a2, "end"); tan(b, "a", a1, "end"); tan(b, "b", a2, "start");
  return { a1, a2, t, b };
}
for (const [L, r] of [[30, 5], [10, 10], [2, 10]] as const)
  for (const which of ["x", "y", "both"]) test(`${L} ${r} ${which}`, () => {
    const doc = new CADDocument({ width: 600, height: 400 }, "mm");
    const part = new RectEntity({ x: 0, y: 0 }, { x: 200, y: 120 }); doc.add(part);
    const s = slot(doc, 60, 40, L, r);
    if (which !== "y") doc.dimensions.push(makeDimension("horizontal", { points: [{ entityId: part.id, key: "bl" }, { entityId: s.t.id, key: "mid" }], value: 90, offset: 0, driving: true, hidden: true }));
    if (which !== "x") doc.dimensions.push(makeDimension("vertical", { points: [{ entityId: part.id, key: "bl" }, { entityId: s.a1.id, key: "c" }], value: 70, offset: 0, driving: true, hidden: true }));
    const res = runSolveOn(doc);
    const f = (p: { x: number; y: number }) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
    appendFileSync("/tmp-slot.txt".slice(1), [L, r, which, "c1", f(s.a1.center), "c2", f(s.a2.center), "r", s.a1.radius.toFixed(3), "part", f(part.p0), f(part.p1), JSON.stringify(res)].join(" ") + "\n");
  });
