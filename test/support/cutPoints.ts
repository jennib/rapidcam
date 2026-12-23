export interface CutPoint {
  x: number;
  y: number;
  z: number;
}

/**
 * Points ALONG every cutting move of a posted program, in order, no further apart
 * than `step` mm, arcs followed round their curve.
 *
 * Reading only the ends of the moves says little about a curved cut: the arc
 * fitter posts a whole cove as one G2, whose two ends are both on the outline
 * however wrong the radius is. Tests that did so passed on the points of the old
 * whole-lap descent, which happened to be posted as short lines.
 */
export function cutPoints(gcode: string, step = 0.5): CutPoint[] {
  const out: CutPoint[] = [];
  let at: CutPoint = { x: 0, y: 0, z: 0 };
  for (const raw of gcode.split("\n")) {
    const line = raw.replace(/;.*$/, "").trim();
    const g = /^G([0123])\b/.exec(line);
    if (!g) continue;
    const word = (c: string): number | null => {
      const m = new RegExp(`${c}(-?[\\d.]+)`).exec(line);
      return m ? Number(m[1]) : null;
    };
    const to = { x: word("X") ?? at.x, y: word("Y") ?? at.y, z: word("Z") ?? at.z };
    const from = at;
    at = to;
    if (g[1] === "0" || (word("X") === null && word("Y") === null)) continue;

    if (g[1] === "1") {
      const k = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / step));
      for (let i = 0; i <= k; i++) {
        const t = i / k;
        out.push({
          x: from.x + (to.x - from.x) * t,
          y: from.y + (to.y - from.y) * t,
          z: from.z + (to.z - from.z) * t,
        });
      }
      continue;
    }
    const c = { x: from.x + (word("I") ?? 0), y: from.y + (word("J") ?? 0) };
    const r = Math.hypot(from.x - c.x, from.y - c.y);
    const a0 = Math.atan2(from.y - c.y, from.x - c.x);
    const turn = g[1] === "2" ? -1 : 1;
    let sweep = turn * (Math.atan2(to.y - c.y, to.x - c.x) - a0);
    while (sweep <= 1e-6) sweep += 2 * Math.PI; // ends that coincide are a full turn
    const k = Math.max(1, Math.ceil((r * sweep) / step));
    for (let i = 0; i <= k; i++) {
      const a = a0 + turn * sweep * (i / k);
      out.push({
        x: c.x + r * Math.cos(a),
        y: c.y + r * Math.sin(a),
        z: from.z + (to.z - from.z) * (i / k),
      });
    }
  }
  return out;
}
