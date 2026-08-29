/**
 * Read cutting moves out of a program, the way a machine reads them.
 *
 * ## The trap this exists to close
 *
 * G-code is MODAL. A word that does not change is not repeated, so a constant-Z
 * contour — the steep pass, waterline roughing, anything that holds a depth —
 * sets `Z` once and then emits `G1 X.. Y..` with no `Z` at all:
 *
 *     G1 X21 Y18.506 Z-9.2 F1500
 *     G1 X20.6 Y18.506            <- same Z. Still cutting. No Z word.
 *
 * A reader matching `G1 X.. Y.. Z..` therefore sees every raster move and NOT
 * ONE contour move. That is not a small omission: it reports a fully machined
 * vertical wall as untouched, and it does so silently, because the moves it does
 * find look perfectly reasonable.
 *
 * This cost real time. `scripts/vertical-wall-probe.ts` concluded that walls got
 * no passes at all and that a flat end mill "machines the part away"; both were
 * the parser, not the app. The measurement was wrong in the direction that made
 * the code look broken, which is the direction that gets acted on.
 *
 * So: one parser, tracking modal state, used by the tests and the probes rather
 * than hand-rolled per file. Ten test files still roll their own `matchAll(/G1
 * X.. Y.. Z../)`; those are safe only while nothing they drive emits contours,
 * which is a property of the fixture rather than of the assertion.
 */

/** One commanded position while cutting, with modal words resolved. */
export interface GMove {
  x: number;
  y: number;
  z: number;
}

const NL = String.fromCharCode(10);

/**
 * Every position commanded under a feed move (`G1`), with `X`/`Y`/`Z` carried
 * forward from earlier lines. Rapids (`G0`) set the position but are not cuts,
 * so they are tracked and excluded.
 */
export function cuttingMoves(gcode: string): GMove[] {
  const moves: GMove[] = [];
  let x = 0;
  let y = 0;
  let z = 0;
  let feeding = false;
  for (const raw of gcode.split(NL)) {
    const code = raw.replace(/;.*$/, "").trim();
    if (!code) continue;
    const rapid = /\bG0\b/.test(code);
    const feed = /\bG1\b/.test(code);
    const mx = code.match(/X(-?[\d.]+)/);
    const my = code.match(/Y(-?[\d.]+)/);
    const mz = code.match(/Z(-?[\d.]+)/);
    if (!rapid && !feed && !mx && !my && !mz) continue;
    if (mx) x = Number(mx[1]);
    if (my) y = Number(my[1]);
    if (mz) z = Number(mz[1]);
    if (rapid) feeding = false;
    else if (feed) feeding = true;
    if (feeding && (mx || my || mz)) moves.push({ x, y, z });
  }
  return moves;
}

/**
 * Cutting moves whose Z falls in `[lo, hi]` — the band test a wall claim needs.
 *
 * Stated as a band rather than "below the surface" because the question is
 * usually which PART of the model a pass reached: the top, the wall, or the
 * ground around it.
 */
export function movesInBand(gcode: string, lo: number, hi: number): GMove[] {
  return cuttingMoves(gcode).filter((m) => m.z >= lo && m.z <= hi);
}
