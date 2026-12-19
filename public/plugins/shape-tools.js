// Shape tools: two selection commands, and the worked example of plugin API 4.
//
// Install it from Plugins > Browse plugins, or Plugins > Install from file…
// Then select some shapes and run a command from the Plugins menu, or
// right-click the selection > Plugins. The guide that explains every call used
// here is at https://rapidcam.app/docs/plugins.md#selection-commands.
//
// A command is given copies of the shapes you selected, and nothing else of
// your design. It answers with edits (change a shape, replace it, remove it,
// draw a new one), which RapidCAM checks and applies as one undo step.

definePlugin({
  id: "rapidcam.shape-tools",
  name: "Shape tools",
  version: "1.0.0",
  author: "RapidCAM",
  description: "Simplify polylines, and a bolt circle round a selected circle.",
  api: 4,
  commands: [
    {
      id: "simplify",
      name: "Simplify polylines",
      description: "Removes points that lie within a tolerance of the line through their neighbours",
      accepts: ["polyline"],
      params: [{ name: "tolerance", label: "Tolerance", default: 0.05, min: 0.001, max: 10, unit: "len" }],
      run(sel, out, p) {
        let removed = 0;
        for (const s of sel.shapes) {
          if (s.readOnly) continue;
          const pts = s.closed ? simplifyClosed(s.points, p.tolerance) : simplifyOpen(s.points, p.tolerance);
          if (pts.length < s.points.length) {
            removed += s.points.length - pts.length;
            out.edit(s.ref, { points: pts });
          }
        }
        // A thrown message is shown to the user, and nothing changes.
        if (removed === 0) throw new Error("No point lies within the tolerance, so nothing was simplified.");
      },
    },
    {
      id: "bolt-circle",
      name: "Bolt circle",
      description: "Draws holes evenly round the centre of each selected circle",
      accepts: ["circle"],
      params: [
        { name: "count", label: "Holes", default: 6, min: 2, max: 360, int: true },
        { name: "pitch", label: "Bolt circle diameter (0 = 3/4 of the circle)", default: 0, min: 0, max: 10000, unit: "len" },
        { name: "hole", label: "Hole diameter", default: 6, min: 0.1, max: 1000, unit: "len" },
      ],
      run(sel, out, p) {
        for (const c of sel.shapes) {
          const r = p.pitch > 0 ? p.pitch / 2 : c.radius * 0.75;
          for (let i = 0; i < p.count; i++) {
            const a = (i * 2 * Math.PI) / p.count + Math.PI / 2;
            out.circle({ x: c.center.x + r * Math.cos(a), y: c.center.y + r * Math.sin(a) }, p.hole / 2);
          }
        }
      },
    },
  ],
});

// --- Ramer–Douglas–Peucker ---------------------------------------------------

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The points of an open run to keep: its two ends, and every point further than `tol` from the simplified line. */
function simplifyOpen(points, tol) {
  if (points.length <= 2) return points.slice();
  const keep = new Array(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  // An explicit stack, not recursion: a DXF curve can have tens of thousands of points.
  const stack = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop();
    let worst = -1;
    let at = -1;
    for (let i = first + 1; i < last; i++) {
      const d = distanceToSegment(points[i], points[first], points[last]);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at !== -1 && worst > tol) {
      keep[at] = true;
      stack.push([first, at], [at, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** A closed loop: split at the point furthest from the first, simplify both halves. */
function simplifyClosed(points, tol) {
  if (points.length <= 3) return points.slice();
  let far = 1;
  for (let i = 1; i < points.length; i++) {
    if (Math.hypot(points[i].x - points[0].x, points[i].y - points[0].y) >
        Math.hypot(points[far].x - points[0].x, points[far].y - points[0].y)) far = i;
  }
  const a = simplifyOpen(points.slice(0, far + 1), tol);
  const b = simplifyOpen(points.slice(far).concat([points[0]]), tol);
  const loop = a.concat(b.slice(1, -1));
  return loop.length >= 3 ? loop : points.slice();
}
