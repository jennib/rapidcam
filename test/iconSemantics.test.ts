import { describe, expect, it } from "vitest";
import { CONSTRAINT_ICONS } from "../src/ui/constraintIcons";
import { STATE_ICONS } from "../src/ui/stateIcons";
import { ALIGN_ICONS } from "../src/ui/alignBar";
import { ICONS } from "../src/tools/icons";
import { CONSTRAINT_GLYPH } from "../src/model/constraints";
import { HELP_TOPICS } from "../src/docs/helpContent";

/**
 * What an interface icon DRAWS, checked against what it CLAIMS.
 *
 * Three of these came out of reading the rendered bar rather than the source,
 * and none of them was catchable by any test that existed:
 *
 * - `pointOnArc` drew its point five units clear of the arc it was supposedly
 *   on — a dome with a dot floating above the apex, which also read as a head
 *   and shoulders. The constraint's whole meaning is "this point lies on that
 *   curve", and the picture showed it not lying on it.
 * - `symmetric` and the Align bar's `centerH` were the same drawing (dashed
 *   vertical axis, rounded box either side) differing by two units of rect
 *   height, sitting eight buttons apart in one toolbar.
 * - The Ellipse tool and the Layers panel's "visible" eye were both an
 *   axis-aligned ellipse with a filled pupil, on screen at the same time.
 *
 * So: the first is arithmetic, and is checked as arithmetic. The other two are
 * judgements about legibility that a test cannot make — but it CAN refuse the
 * degenerate case, an icon that is byte-for-byte another icon, and it can pin
 * the specific pairs that were confused so a later edit cannot walk them back
 * together.
 */

/** Pull `cx`, `cy`, `r` off every `<circle>` in an icon's markup. */
function circles(svg: string): { cx: number; cy: number; r: number }[] {
  const out: { cx: number; cy: number; r: number }[] = [];
  const re = /<circle\s+cx="([-\d.]+)"\s+cy="([-\d.]+)"\s+r="([-\d.]+)"/g;
  for (let m = re.exec(svg); m; m = re.exec(svg)) {
    out.push({ cx: Number(m[1]), cy: Number(m[2]), r: Number(m[3]) });
  }
  return out;
}

/** The single `<path d="…">` of an arc icon, as its numbers. */
function arcOf(svg: string): { x1: number; y1: number; r: number; x2: number; y2: number } {
  const m = /<path d="M([-\d.]+) ([-\d.]+)A([-\d.]+) [-\d.]+ 0 [01] [01] ([-\d.]+) ([-\d.]+)"/.exec(
    svg,
  );
  if (!m) throw new Error(`no arc path in: ${svg}`);
  return { x1: +m[1], y1: +m[2], r: +m[3], x2: +m[4], y2: +m[5] };
}

describe("icon semantics", () => {
  // Control. Every assertion below reads a specific icon out of a specific
  // table; a rename that emptied one would make the geometry checks vacuous
  // rather than red.
  it("reads the icon tables it is asserting about", () => {
    expect(Object.keys(CONSTRAINT_ICONS).length).toBe(18);
    expect(Object.keys(ALIGN_ICONS)).toEqual(["centerH", "centerV", "centerBoth"]);
    for (const k of ["ellipse", "offset", "trim", "play", "pause", "clock"] as const) {
      expect(ICONS[k], `ICONS.${k} missing`).toMatch(/^<svg/);
    }
  });

  /**
   * The "point on X" family: the ring must sit ON the curve, to within the
   * stroke. The old `pointOnArc` missed by 4.9 units of a 24-unit box.
   */
  it("draws point-on-circle's point on the circle", () => {
    const cs = circles(CONSTRAINT_ICONS.pointOnCircle);
    expect(cs.length).toBe(2);
    // The big one is the circle; the small one is the point marker.
    const [circle, ring] = cs[0].r > cs[1].r ? [cs[0], cs[1]] : [cs[1], cs[0]];
    const d = Math.hypot(ring.cx - circle.cx, ring.cy - circle.cy);
    expect(
      Math.abs(d - circle.r),
      `point is ${d.toFixed(2)} from centre, r=${circle.r}`,
    ).toBeLessThan(0.3);
  });

  it("draws point-on-arc's point on the arc", () => {
    const arc = arcOf(CONSTRAINT_ICONS.pointOnArc);
    const ring = circles(CONSTRAINT_ICONS.pointOnArc)[0];
    // Both endpoints are `r` from the arc's centre; solve for it, then require
    // the ring to be `r` from that centre too.
    const candidates = arcCentres(arc);
    const onSome = candidates.some(
      (c) => Math.abs(Math.hypot(ring.cx - c.x, ring.cy - c.y) - arc.r) < 0.3,
    );
    expect(
      onSome,
      `ring (${ring.cx}, ${ring.cy}) is not r=${arc.r} from either centre ` +
        candidates.map((c) => `(${c.x.toFixed(2)}, ${c.y.toFixed(2)})`).join(" or "),
    ).toBe(true);
  });

  /**
   * Mutation control for the two checks above: move the point off the curve and
   * the arithmetic must reject it. Without this, a regex that silently stopped
   * matching would make both tests pass while reading nothing.
   */
  it("rejects a point that is not on its curve", () => {
    const off = `<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="6" r="3" fill="none"/>`;
    const cs = circles(off);
    const [circle, ring] = cs[0].r > cs[1].r ? [cs[0], cs[1]] : [cs[1], cs[0]];
    const d = Math.hypot(ring.cx - circle.cx, ring.cy - circle.cy);
    expect(Math.abs(d - circle.r)).toBeGreaterThan(0.3);
  });

  /**
   * No two icons may be the same drawing. `centerH` and `symmetric` were not
   * quite identical — they differed by 2 units of rect height — so this alone
   * would not have caught them; the pair check below is what pins that.
   */
  it("has no two identical icons across the interface", () => {
    const all = new Map<string, string>();
    const add = (prefix: string, table: Record<string, string>) => {
      for (const [k, v] of Object.entries(table)) {
        const prior = all.get(v);
        expect(prior, `${prefix}.${k} is the same drawing as ${prior}`).toBeUndefined();
        all.set(v, `${prefix}.${k}`);
      }
    };
    add("ICONS", ICONS);
    add("CONSTRAINT_ICONS", CONSTRAINT_ICONS);
    add("STATE_ICONS", STATE_ICONS);
    add("ALIGN_ICONS", ALIGN_ICONS);
    expect(all.size).toBeGreaterThan(50);
  });

  /**
   * The three pairs that were actually confused on screen, pinned by the
   * feature that separates them. An equality check cannot express "these look
   * alike"; naming the distinguishing feature can.
   */
  it("keeps the pairs that were confused apart", () => {
    // Symmetric draws points about an axis; centerH draws a subject between
    // container edges. Neither may go back to two flanking <rect>s.
    expect(CONSTRAINT_ICONS.symmetric).not.toMatch(/<rect/);
    expect((ALIGN_ICONS.centerH.match(/<rect/g) ?? []).length).toBe(1);

    // The Ellipse tool must not be an axis-aligned ellipse with a centre dot —
    // that is STATE_ICONS.eye's figure.
    expect(ICONS.ellipse).toMatch(/rotate\(/);
    expect(circles(ICONS.ellipse).length).toBe(0);

    // Offset must not be concentric circles — that is the Concentric constraint.
    expect(ICONS.offset).not.toMatch(/<circle/);
    expect(CONSTRAINT_ICONS.concentric).toMatch(/<circle/);

    // Point-on-line and Midpoint differed only by where one dot sat on an
    // identical line. Midpoint carries end ticks; point-on-line does not.
    expect(CONSTRAINT_ICONS.midpoint).toMatch(/M3\.5 8\.5v7/);
    expect(CONSTRAINT_ICONS.pointOnLine).not.toMatch(/v7/);
  });

  /**
   * Tangent draws something that actually touches.
   *
   * It was a circle with a vertical line down its right side — the SolidWorks
   * arrangement, and at 20px a lowercase "d". The line is horizontal and full
   * width now, with the circle resting on it, so the contact point is the
   * bottom of the circle where the eye goes rather than its rightmost extreme,
   * which is the hardest place on a circle to see a touch.
   *
   * Whatever the arrangement, the two have to MEET: a tangent icon whose line
   * misses the circle, or cuts it, is the same class of defect as
   * `pointOnArc`'s point floating clear of its arc. One of the drafts for this
   * cut the circle by 1.8 units and looked, correctly, like a lasso.
   */
  it("draws tangent's line touching its circle, at exactly one point", () => {
    const svg = CONSTRAINT_ICONS.tangent;
    const c = circles(svg)[0];
    const m = /<path d="M([-\d.]+) ([-\d.]+)h([-\d.]+)"/.exec(svg);
    expect(m, `no horizontal line in tangent: ${svg}`).not.toBeNull();
    const lineY = Number(m![2]);
    const x0 = Number(m![1]);
    const x1 = x0 + Number(m![3]);
    // Touching: the centre is exactly r from the line.
    expect(
      Math.abs(Math.abs(c.cy - lineY) - c.r),
      "the line does not touch the circle",
    ).toBeLessThan(0.05);
    // ...and the contact point is ON the drawn segment, not past its end.
    expect(c.cx).toBeGreaterThan(x0);
    expect(c.cx).toBeLessThan(x1);
    // The line has to read as a line, not as a stem: wider than the circle.
    expect(x1 - x0).toBeGreaterThan(c.r * 2 * 1.5);
    expect(svg, "the vertical line is what made it a 'd'").not.toMatch(/v1[0-9]/);
  });

  /**
   * Perpendicular draws the right-angle tick, which is the whole difference
   * between "these two meet" and "these two meet SQUARE". Without it the icon
   * is a plain corner, and read as an "L".
   */
  it("draws perpendicular's right-angle tick, in the corner", () => {
    const svg = CONSTRAINT_ICONS.perpendicular;
    const arms = /<path d="M([-\d.]+) ([-\d.]+)v([-\d.]+)h([-\d.]+)"/.exec(svg);
    expect(arms, `no corner in perpendicular: ${svg}`).not.toBeNull();
    const cornerX = Number(arms![1]);
    const cornerY = Number(arms![2]) + Number(arms![3]);

    const tick = /<path d="M([-\d.]+) ([-\d.]+)h([-\d.]+)v([-\d.]+)"/.exec(svg);
    expect(tick, `no right-angle tick in perpendicular: ${svg}`).not.toBeNull();
    const tx = Number(tick![1]);
    const ty = Number(tick![2]);
    const size = Number(tick![3]);
    // It starts on the vertical arm and closes back onto the horizontal one.
    expect(tx).toBe(cornerX);
    expect(ty + Number(tick![4])).toBeCloseTo(cornerY, 5);
    expect(size, "the tick is bigger than the corner it marks").toBeLessThan(6);
  });

  /**
   * Collinear draws two SEGMENTS on one line — the convention, and also, as two
   * equal dashes, a hyphen pair. Unequal lengths and marked endpoints are what
   * make them read as line entities; the one thing that must never drift is the
   * claim itself, which is that they are collinear.
   */
  it("draws collinear's segments on one line, unequal, with their ends marked", () => {
    const svg = CONSTRAINT_ICONS.collinear;
    const segs = [...svg.matchAll(/<path d="M([-\d.]+) ([-\d.]+)h([-\d.]+)"/g)].map((m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
      len: Number(m[3]),
    }));
    expect(segs.length, "collinear should draw two segments").toBe(2);
    expect(segs[0].y, "the two segments are not on the same line").toBe(segs[1].y);
    expect(segs[0].len, "two equal dashes read as a hyphen pair").not.toBe(segs[1].len);
    // A gap between them, or they are one segment drawn twice.
    expect(segs[1].x).toBeGreaterThan(segs[0].x + segs[0].len);

    const dots = circles(svg);
    expect(dots.length, "each segment's ends should be marked").toBe(4);
    const xs = dots.map((d) => d.cx).sort((a, b) => a - b);
    expect(xs).toEqual(
      [segs[0].x, segs[0].x + segs[0].len, segs[1].x, segs[1].x + segs[1].len].sort(
        (a, b) => a - b,
      ),
    );
    for (const d of dots) expect(d.cy, "a dot is off the line").toBe(segs[0].y);
  });

  /**
   * A bezier's handles point at its control points. Drawing a handle anywhere
   * else is a picture of a curve that does not exist — and the handles are the
   * only thing separating this icon from the Spline tool's.
   */
  it("draws the bezier tool's handles along its own control points", () => {
    const svg = ICONS.bezier;
    const cubic =
      /<path d="M([-\d.]+) ([-\d.]+) C([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/.exec(
        svg,
      );
    expect(cubic, `no cubic in the bezier icon: ${svg}`).not.toBeNull();
    const [p0, c1, c2, p1] = [
      { x: +cubic![1], y: +cubic![2] },
      { x: +cubic![3], y: +cubic![4] },
      { x: +cubic![5], y: +cubic![6] },
      { x: +cubic![7], y: +cubic![8] },
    ];
    const lines = [
      ...svg.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g),
    ].map((m) => [
      { x: +m[1], y: +m[2] },
      { x: +m[3], y: +m[4] },
    ]);
    expect(lines.length, "a cubic has two handles").toBe(2);
    const joins = lines.map(([a, b]) => `${a.x},${a.y}->${b.x},${b.y}`).sort();
    expect(joins).toEqual(
      [`${p0.x},${p0.y}->${c1.x},${c1.y}`, `${p1.x},${p1.y}->${c2.x},${c2.y}`].sort(),
    );
    // Short handles. The old ones were fourteen units of near-vertical line at
    // each end, which with the curve between them came out as a slanted "H".
    for (const [a, b] of lines) {
      expect(
        Math.hypot(b.x - a.x, b.y - a.y),
        "a handle long enough to read as a stem",
      ).toBeLessThan(9);
    }
  });

  /**
   * A dash that carries meaning stays a dash.
   *
   * `icons.ts` said Trim drew "the middle dashed to indicate removal". It drew
   * three plain strokes with a 4-unit gap — no `stroke-dasharray` anywhere —
   * and at 24px the gap vanished, so the icon rendered as a plain `+`, the
   * shape the Point tool's crosshair also renders as. A comment is not a
   * drawing.
   *
   * The first draft of this test scanned comments for the word "dashed" and
   * required a `stroke-dasharray` in the same icon. It failed immediately, on
   * the rewritten Trim comment — which mentions the dash precisely to explain
   * that Trim does NOT have one. A word-scan cannot tell a claim from a
   * history, and the comments worth writing are the ones that give the history.
   *
   * So the checkable claim is the other way round: these five icons use a dash
   * to mean something — a mirror axis, a ghosted extension, a centreline — and
   * none of them may quietly lose it.
   */
  it("keeps the dashes that carry meaning", () => {
    for (const name of ["mirror", "extend"] as const) {
      expect(ICONS[name], `${name} lost its dash`).toMatch(/stroke-dasharray/);
    }
    expect(CONSTRAINT_ICONS.symmetric).toMatch(/stroke-dasharray/);
    expect(ALIGN_ICONS.centerH).toMatch(/stroke-dasharray/);
    expect(ALIGN_ICONS.centerV).toMatch(/stroke-dasharray/);

    // And Trim is scissors now, not a cross: two handle rings and no dash.
    expect((ICONS.trim.match(/<circle/g) ?? []).length).toBe(2);
    expect(ICONS.trim).not.toMatch(/stroke-dasharray/);
  });

  /**
   * The help's Badge column is a hand-written copy of `CONSTRAINT_GLYPH`. It is
   * the canvas badge — NOT the toolbar, which draws SVG icons. The help said
   * "click the glyph on the CONSTRAINTS toolbar" and then listed characters
   * that had not been on that toolbar since the icons landed.
   */
  it("teaches the canvas badges that the renderer actually draws", () => {
    const topic = HELP_TOPICS.find((t) => t.id === "constraints");
    expect(topic).toBeDefined();
    const section = topic?.sections.find((s) => /Roster/.test(s.heading ?? ""));
    expect(section?.table).toBeDefined();
    const rows = section?.table?.rows ?? [];
    expect(rows.length).toBe(18);

    const taught = new Set(rows.map((r) => r[1].replace(/^\[|\]$/g, "")));
    for (const [type, glyph] of Object.entries(CONSTRAINT_GLYPH)) {
      expect(taught.has(glyph), `help never shows ${type}'s badge "${glyph}"`).toBe(true);
    }
    // And it must not send the reader to the toolbar for these characters.
    expect(section?.body ?? "").not.toMatch(/click the glyph on the/i);
    expect(section?.table?.headers?.[1]).toBe("Badge");
  });
});

/** The two possible centres of a circular arc through two points at radius r. */
function arcCentres(a: {
  x1: number;
  y1: number;
  r: number;
  x2: number;
  y2: number;
}): { x: number; y: number }[] {
  const mx = (a.x1 + a.x2) / 2;
  const my = (a.y1 + a.y2) / 2;
  const dx = a.x2 - a.x1;
  const dy = a.y2 - a.y1;
  const half = Math.hypot(dx, dy) / 2;
  const h = Math.sqrt(Math.max(0, a.r * a.r - half * half));
  const ux = -dy / (half * 2);
  const uy = dx / (half * 2);
  return [
    { x: mx + ux * h, y: my + uy * h },
    { x: mx - ux * h, y: my - uy * h },
  ];
}
