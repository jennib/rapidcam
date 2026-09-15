/**
 * Stroke SVG icons for the constraint types, drawn in the same 24x24
 * currentColor style as tools/icons.ts and ui/stateIcons.ts. They replace the
 * mixed-character CONSTRAINT_GLYPH (letters H/V/T/M, emoji-ish ⚓ / ◀▶) on the
 * HTML surfaces — the constraint bar and the design tree — with one consistent
 * drawn symbol per type.
 *
 * Stroke width 2 matches the tool icons (`.tool-btn svg` sets stroke-width: 2),
 * and each glyph is drawn to fill the 24x24 box so a constraint button reads as
 * the same visual weight as a tool button.
 *
 * The canvas renderer keeps CONSTRAINT_GLYPH text badges: a canvas cannot draw
 * SVG, and those badges are tiny and conventional. This is the same "one fact,
 * two renderings" split the status bar already uses (html + short).
 */
import type { ConstraintType } from "../model/constraints";

const wrap = (inner: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

/**
 * The constrained point, in the three "point on X" icons and in `symmetric`: a
 * RING, not a filled dot.
 *
 * A filled dot on a stroke does one of two wrong things, and it did both here.
 * Sitting off-centre on a line it reads as an arrowhead — `pointOnLine` drew a
 * dot at x=17 on a full-width line and came out as `→`. Sitting on a curve it
 * merges into the stroke — `pointOnCircle` put one at the circle's apex and
 * came out as a balloon with a knot. A ring stays legible against a stroke it
 * crosses, and it makes the three read as one family that differs only in what
 * the point is on.
 */
const RING = (x: number, y: number): string => `<circle cx="${x}" cy="${y}" r="3" fill="none"/>`;

export const CONSTRAINT_ICONS: Record<ConstraintType, string> = {
  coincident: wrap(
    `<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>`,
  ),
  horizontal: wrap(`<path d="M3 12h18"/>`),
  vertical: wrap(`<path d="M12 3v18"/>`),
  parallel: wrap(`<path d="M8 4l12 12"/><path d="M4 8l12 12"/>`),
  /**
   * Two lines meeting at a right angle, with the RIGHT-ANGLE TICK in the
   * corner. Without the tick it is a plain corner, which is how it read: an
   * "L". The tick is the drafting mark for exactly this, it is what SolidWorks
   * and AutoCAD draw, and it is what separates "these two meet" from "these two
   * meet SQUARE".
   */
  perpendicular: wrap(`<path d="M7 3v14h14"/><path d="M7 13.5h3.5v3.5"/>`),
  equal: wrap(`<path d="M4 9h16"/><path d="M4 15h16"/>`),
  concentric: wrap(`<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/>`),
  pointOnLine: wrap(`<path d="M3 12h18"/>${RING(9, 12)}`),
  /**
   * A circle resting on a line it touches at one point — centre (8.5, 13.5),
   * r 4.5, so the contact is exactly (8.5, 18) on the line at y=18.
   *
   * It was the same two elements arranged as a circle with a VERTICAL line down
   * its right side, which is the SolidWorks arrangement and also, at 20px, a
   * lowercase "d". Turning the line horizontal and running it the full width
   * gets the letter out of it and makes the line read as a line rather than as
   * a stem: the contact point is now the bottom of the circle, where the eye
   * goes, instead of its rightmost extreme, which is the hardest place to see a
   * touch.
   */
  tangent: wrap(`<path d="M2 18h20"/><circle cx="8.5" cy="13.5" r="4.5"/>`),
  /**
   * An arc with the point ON it. The old drawing was a dome — a semicircle
   * sitting on the baseline with a dot floating above its apex — which read as
   * a head and shoulders, and was also simply false: the dot was at cy=10 while
   * the arc's apex was at y≈14.9, five units clear of the curve it claimed the
   * point was on. This arc is a quarter of a circle centred (4,4) r=16, so the
   * ring at (15.3, 15.3) is exactly on it (4 + 16·cos45°, 4 + 16·sin45°).
   */
  pointOnArc: wrap(`<path d="M4 20A16 16 0 0 1 20 4"/>${RING(15.3, 15.3)}`),
  /** Ring at 45°, i.e. (12 + 8.5·cos45°, 12 − 8.5·sin45°) ≈ (18, 6) — on the circle. */
  pointOnCircle: wrap(`<circle cx="12" cy="12" r="8.5"/>${RING(18, 6)}`),
  /**
   * Two points held symmetric about an axis. Drawn as the two POINTS the
   * constraint takes, not as two boxes: the box version was indistinguishable
   * from the Align bar's "Center horizontally" in the same strip.
   */
  symmetric: wrap(`<path d="M12 3v18" stroke-dasharray="3 3"/>${RING(5, 12)}${RING(19, 12)}`),
  /**
   * Two SEGMENTS on one line — unequal, with their four endpoints marked.
   *
   * Two equal dashes is the convention (SolidWorks draws exactly that) and it
   * is also, at 20px, a hyphen pair: nothing says the marks are line entities
   * rather than punctuation. The endpoint dots are the constraint bar's own
   * vocabulary for "a point" (see `coincident`, `midpoint`, `fixed`), and
   * unequal lengths stop the pair reading as a symmetrical glyph.
   */
  collinear: wrap(
    `<path d="M2.5 12h5"/><path d="M11.5 12h10"/>` +
      `<circle cx="2.5" cy="12" r="1.5" fill="currentColor" stroke="none"/>` +
      `<circle cx="7.5" cy="12" r="1.5" fill="currentColor" stroke="none"/>` +
      `<circle cx="11.5" cy="12" r="1.5" fill="currentColor" stroke="none"/>` +
      `<circle cx="21.5" cy="12" r="1.5" fill="currentColor" stroke="none"/>`,
  ),
  /**
   * The span, with its halves marked. End ticks are what separate this from
   * `pointOnLine` — without them the two differed only by where the dot sat
   * along an identical line, five of twenty-four units apart.
   */
  midpoint: wrap(
    `<path d="M3 12h18"/><path d="M3.5 8.5v7M20.5 8.5v7"/>` +
      `<circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none"/>`,
  ),
  angle: wrap(`<path d="M4 20h16"/><path d="M4 20L20 4"/>`),
  fixedPoint: wrap(`<circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16"/>`),
  center: wrap(`<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><circle cx="12" cy="12" r="3.5"/>`),
  fixed: wrap(
    `<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/><path d="M12 15v6"/><path d="M8 20h8"/>`,
  ),
};
