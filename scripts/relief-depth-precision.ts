/**
 * Is the 8-bit heightfield store what causes relief terracing? Measure it.
 *
 * `stlHeightfield` encodes `byte = round(255·(z−zMin)/range)` (stlHeightfield.ts:494),
 * so a 25 mm model carries a 98 µm depth quantum. The plan doc has called that
 * "visible terracing on a smooth dome" since Phase 1 and left it OPEN — the
 * number is arithmetic, nobody has looked at a toolpath.
 *
 * There is a SECOND quantiser downstream: `rasterField` rounds the level to
 * `levelStep`, default `1/255` (rasterEngrave.ts:190, :356), and
 * `reliefEncodingFor` does not override it for heightfields. So widening the
 * store alone cannot change the cut. This probe measures both terms:
 *
 *   A  8-bit store, levelStep 1/255   — today
 *   B  8-bit store, levelStep 1/4096  — the field quantiser alone
 *   C  exact store, levelStep 1/4096  — the ceiling
 *
 * C is fed a double-precision replay of the SAME point-sample z-buffer over the
 * SAME triangles at the SAME cell centres, so tessellation cancels exactly and
 * the only thing separating it from A is precision. The replay is verified by
 * re-applying the shipped encoding to it: it must reproduce `hf.gray` byte for
 * byte. A mismatch means the replay is wrong and every number below it is void,
 * so that check prints first and says so.
 *
 * Run: npx tsx scripts/relief-depth-precision.ts [stepover-mm]
 */
import { type RasterField, rasterField } from "../src/cam/rasterEngrave";
import { HEIGHTFIELD_WHITE_THRESHOLD } from "../src/cam/reliefEncoding";
import { cuspHeight } from "../src/cam/scallop";
import { type Heightfield, stlHeightfield } from "../src/cam/stlHeightfield";
import { type ToolShape, toolTipField } from "../src/cam/toolProfile";
import { type STLMesh, parseSTL } from "../src/io/stlImport";
import { type Tri, binarySTL, hemisphere } from "../test/stlFixtures";

const FINE_STEP = 1 / 4096;
const EDGE_EPS = 1e-7;
/** The finish tool the arms are judged with. */
const TOOL: ToolShape = { diameter: 3, toolType: "ball-nose" };

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/**
 * A plane sloping in +x, from z=0 to z=H over width W. Exactly representable by
 * triangles, so the replay and the rasteriser agree to the last ulp, and the
 * constant slope makes terracing legible: a depth quantum q spreads into a flat
 * of width q/tan(theta).
 */
function ramp(W: number, D: number, H: number): Tri[] {
  return [
    [0, 0, 0, W, 0, H, W, D, H],
    [0, 0, 0, W, D, H, 0, D, 0],
  ];
}

// ---------------------------------------------------------------------------
// The reference field: the shipped z-buffer, replayed in doubles.
// ---------------------------------------------------------------------------

/** Cell-centre max-Z over the triangles, double precision. -Infinity = uncovered. */
function exactHeights(mesh: STLMesh, hf: Heightfield): Float64Array {
  const nx = hf.width;
  const ny = hf.height;
  const minU = mesh.min.x;
  const maxV = mesh.max.y;
  const cw = hf.widthMM / nx;
  const ch = hf.heightMM / ny;
  const z = new Float64Array(nx * ny).fill(-Infinity);
  const v = mesh.vertices;

  for (let t = 0; t < mesh.count; t++) {
    const o = t * 9;
    const au = v[o];
    const av = v[o + 1];
    const ah = v[o + 2];
    const bu = v[o + 3];
    const bv = v[o + 4];
    const bh = v[o + 5];
    const cu = v[o + 6];
    const cv = v[o + 7];
    const chgt = v[o + 8];
    const area2 = (bu - au) * (cv - av) - (bv - av) * (cu - au);
    if (!(Math.abs(area2) > 0)) continue;

    const c0 = Math.max(0, Math.ceil((Math.min(au, bu, cu) - minU) / cw - 0.5));
    const c1 = Math.min(nx - 1, Math.floor((Math.max(au, bu, cu) - minU) / cw - 0.5));
    const r0 = Math.max(0, Math.ceil((maxV - Math.max(av, bv, cv)) / ch - 0.5));
    const r1 = Math.min(ny - 1, Math.floor((maxV - Math.min(av, bv, cv)) / ch - 0.5));

    for (let r = r0; r <= r1; r++) {
      const py = maxV - (r + 0.5) * ch;
      for (let c = c0; c <= c1; c++) {
        const px = minU + (c + 0.5) * cw;
        const w0 = ((bu - px) * (cv - py) - (bv - py) * (cu - px)) / area2;
        if (w0 < -EDGE_EPS) continue;
        const w1 = ((cu - px) * (av - py) - (cv - py) * (au - px)) / area2;
        if (w1 < -EDGE_EPS) continue;
        if (1 - w0 - w1 < -EDGE_EPS) continue;
        const zz = w0 * ah + w1 * bh + (1 - w0 - w1) * chgt;
        const i = r * nx + c;
        if (zz > z[i]) z[i] = zz;
      }
    }
  }
  return z;
}

/** Re-apply the shipped encoding to the replay; it must reproduce `hf.gray`. */
function replayCheck(z: Float64Array, hf: Heightfield): { bad: number; worst: number } {
  const k = 255 / (hf.zMaxMM - hf.zMinMM);
  let bad = 0;
  let worst = 0;
  for (let i = 0; i < z.length; i++) {
    const q =
      z[i] === -Infinity ? 0 : Math.min(255, Math.max(0, Math.round((z[i] - hf.zMinMM) * k)));
    const d = Math.abs(q - hf.gray[i]);
    if (d > 0) bad++;
    if (d > worst) worst = d;
  }
  return { bad, worst };
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

function fieldFor(
  data: Float32Array,
  hf: Heightfield,
  stepover: number,
  levelStep: number,
): RasterField {
  return rasterField(
    { width: hf.width, height: hf.height, data },
    {
      widthMM: hf.widthMM,
      heightMM: hf.heightMM,
      lineIntervalMM: stepover,
      dotPitchMM: stepover,
      tone: "encoded",
      gamma: 1,
      whiteThreshold: HEIGHTFIELD_WHITE_THRESHOLD,
      levelStep,
    },
  );
}

/** Commanded Z at every dot, row-major: `Z = -level × depth`. */
function zOf(f: RasterField, depth: number): Float64Array {
  const out = new Float64Array(f.rows.length * f.cols);
  for (let r = 0; r < f.rows.length; r++) {
    const lv = f.rows[r].levels;
    for (let c = 0; c < f.cols; c++) out[r * f.cols + c] = -lv[c] * depth;
  }
  return out;
}

function diff(a: Float64Array, b: Float64Array): { maxAbs: number; rms: number } {
  let maxAbs = 0;
  let sq = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > maxAbs) maxAbs = d;
    sq += d * d;
  }
  return { maxAbs, rms: Math.sqrt(sq / a.length) };
}

interface Terrace {
  runs: number;
  medianRunMM: number;
  p90RunMM: number;
  maxRunMM: number;
  medianRiserUM: number;
  levels: number;
}

/** Equal-Z run structure along rows — the terracing signature, and the merge cost. */
function terraces(f: RasterField, depth: number): Terrace {
  const lens: number[] = [];
  const risers: number[] = [];
  const distinct = new Set<number>();
  for (const row of f.rows) {
    let run = 1;
    for (let c = 0; c < f.cols; c++) {
      distinct.add(row.levels[c]);
      if (c === 0) continue;
      if (row.levels[c] === row.levels[c - 1]) {
        run++;
      } else {
        lens.push(run);
        risers.push(Math.abs(row.levels[c] - row.levels[c - 1]) * depth);
        run = 1;
      }
    }
    lens.push(run);
  }
  lens.sort((x, y) => x - y);
  risers.sort((x, y) => x - y);
  const q = (a: number[], p: number) => (a.length === 0 ? 0 : a[Math.floor((a.length - 1) * p)]);
  return {
    runs: lens.length,
    medianRunMM: q(lens, 0.5) * f.colPitch,
    p90RunMM: q(lens, 0.9) * f.colPitch,
    maxRunMM: q(lens, 1) * f.colPitch,
    medianRiserUM: q(risers, 0.5) * 1000,
    levels: distinct.size,
  };
}

// ---------------------------------------------------------------------------
// ASCII: a cross-section, because green numbers can still draw the wrong shape.
// ---------------------------------------------------------------------------

function profile(
  label: string,
  f: RasterField,
  depth: number,
  c0: number,
  cols: number,
  rowsHigh = 12,
): void {
  const row = f.rows[Math.floor(f.rows.length / 2)];
  const zs: number[] = [];
  for (let c = c0; c < Math.min(f.cols, c0 + cols); c++) zs.push(-row.levels[c] * depth);
  const lo = Math.min(...zs);
  const hi = Math.max(...zs);
  const span = hi - lo || 1;
  console.log(`  ${label}   Z ${lo.toFixed(4)} .. ${hi.toFixed(4)} mm over ${zs.length} dots`);
  for (let r = 0; r < rowsHigh; r++) {
    const zTop = hi - (r / rowsHigh) * span;
    const zBot = hi - ((r + 1) / rowsHigh) * span;
    let line = "";
    for (const z of zs) line += z <= zTop && z > zBot ? "#" : " ";
    console.log(`    |${line}|`);
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

function run(name: string, tris: Tri[], stepover: number): void {
  const mesh = parseSTL(binarySTL(tris));
  const hf = stlHeightfield(mesh, { up: "+Z", scale: 1, quality: "standard" });
  const depth = hf.zMaxMM - hf.zMinMM;

  const exact = exactHeights(mesh, hf);
  const chk = replayCheck(exact, hf);

  const n = hf.width * hf.height;
  const g8 = new Float32Array(n);
  const gx = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    g8[i] = hf.gray[i] / 255;
    gx[i] = exact[i] === -Infinity ? 0 : (exact[i] - hf.zMinMM) / depth;
  }

  const A = fieldFor(g8, hf, stepover, 1 / 255);
  const B = fieldFor(g8, hf, stepover, FINE_STEP);
  const C = fieldFor(gx, hf, stepover, FINE_STEP);
  // D — the value actually worth shipping. The depth quantum is set to the CUSP
  // the finish pass already leaves, i.e. the surface tolerance the user accepted
  // for this op, so it is derived from the tool and the stepover rather than
  // picked: a 3 mm relief does not buy moves it cannot use, and a 100 mm model is
  // not starved. Never coarser than today. 8-bit store — no format change.
  const cusp = cuspHeight(TOOL, stepover);
  const derivedStep = Number.isFinite(cusp) && cusp > 0 ? Math.min(1 / 255, cusp / depth) : 1 / 255;
  const D = fieldFor(g8, hf, stepover, derivedStep);

  const zA = zOf(A, depth);
  const zB = zOf(B, depth);
  const zC = zOf(C, depth);

  console.log(`\n${"=".repeat(78)}`);
  console.log(name);
  console.log(
    `  grid ${hf.width}x${hf.height} @ ${(hf.widthMM / hf.width).toFixed(4)} mm/cell` +
      `   footprint ${hf.widthMM.toFixed(1)}x${hf.heightMM.toFixed(1)} mm   z-range ${depth.toFixed(2)} mm`,
  );
  console.log(
    `  8-bit quantum ${((depth / 255) * 1000).toFixed(1)} um` +
      `   stepover ${stepover} mm   dots ${A.cols}x${A.rows.length}`,
  );
  // A printed warning is not a guard: it scrolls past, and the numbers under it
  // look like measurements. If the replay does not reproduce the shipped bytes,
  // the reference is wrong and everything below is fiction, so stop.
  if (chk.bad !== 0)
    throw new Error(
      `BASELINE FAILED: the double-precision replay differs from hf.gray on ` +
        `${chk.bad}/${n} cells (worst ${chk.worst} bytes). The reference field is ` +
        `not the shipped one, so every figure this probe would print is void. ` +
        `Check the cell-centre mapping against stlHeightfield's own loop.`,
    );
  console.log(`  replay check: EXACT on all ${n} cells`);

  const dAC = diff(zA, zC);
  const dAB = diff(zA, zB);
  // The one that decides it: how far the CHEAP fix (B, levelStep only, no format
  // change) still sits from the ceiling. A vs B and A vs C are both differences
  // FROM today and say nothing on their own about whether B lands near C.
  const dBC = diff(zB, zC);
  console.log(
    `\n  A vs C (the ceiling): max ${(dAC.maxAbs * 1000).toFixed(1)} um   rms ${(dAC.rms * 1000).toFixed(1)} um`,
  );
  console.log(
    `  A vs B (step alone) : max ${(dAB.maxAbs * 1000).toFixed(1)} um   rms ${(dAB.rms * 1000).toFixed(1)} um`,
  );
  console.log(
    `  B vs C (RESIDUAL)   : max ${(dBC.maxAbs * 1000).toFixed(1)} um   rms ${(dBC.rms * 1000).toFixed(1)} um` +
      `   <- what 16-bit storage would still buy after the one-line levelStep fix`,
  );

  const tA = terraces(A, depth);
  const tC = terraces(C, depth);
  const pad = (s: string | number) => String(s).padEnd(16);
  console.log(`\n  terracing            A (today)        C (exact)`);
  console.log(`    distinct levels    ${pad(tA.levels)} ${tC.levels}`);
  console.log(
    `    equal-Z runs       ${pad(tA.runs)} ${tC.runs}   (${(tC.runs / Math.max(1, tA.runs)).toFixed(2)}x moves)`,
  );
  console.log(
    `    median run         ${pad(tA.medianRunMM.toFixed(3))} ${tC.medianRunMM.toFixed(3)} mm`,
  );
  console.log(`    p90 run            ${pad(tA.p90RunMM.toFixed(3))} ${tC.p90RunMM.toFixed(3)} mm`);
  console.log(`    max run            ${pad(tA.maxRunMM.toFixed(3))} ${tC.maxRunMM.toFixed(3)} mm`);
  console.log(
    `    median riser       ${pad(tA.medianRiserUM.toFixed(1))} ${tC.medianRiserUM.toFixed(1)} um`,
  );

  // -------------------------------------------------------------------------
  // The gouge correction, which is where toolProfile.ts:345 predicts a finer
  // ladder makes "the program grow by orders of magnitude". Measured on the
  // SAME three fields, with the tool the finish pass would actually use.
  // -------------------------------------------------------------------------
  const gA = toolTipField(A, TOOL, depth);
  const gB = toolTipField(B, TOOL, depth);
  const gC = toolTipField(C, TOOL, depth);
  const gD = toolTipField(D, TOOL, depth);

  const uA = terraces(gA, depth);
  const uB = terraces(gB, depth);
  const uC = terraces(gC, depth);
  const uD = terraces(gD, depth);
  const ratio = (u: Terrace) => `${(u.runs / Math.max(1, uA.runs)).toFixed(2)}x`;
  console.log(
    `\n  AFTER the tool-profile dilation (d3 ball-nose, cusp ${(cusp * 1000).toFixed(1)} um)`,
  );
  console.log(
    `                       A (today)        B (1/4096)       C (exact)        D (derived 1/${Math.round(1 / derivedStep)})`,
  );
  console.log(`    equal-Z runs       ${pad(uA.runs)} ${pad(uB.runs)} ${pad(uC.runs)} ${uD.runs}`);
  console.log(
    `    vs today           ${pad("1.00x")} ${pad(ratio(uB))} ${pad(ratio(uC))} ${ratio(uD)}`,
  );
  console.log(
    `    distinct levels    ${pad(uA.levels)} ${pad(uB.levels)} ${pad(uC.levels)} ${uD.levels}`,
  );

  const dgAC = diff(zOf(gA, depth), zOf(gC, depth));
  const dgBC = diff(zOf(gB, depth), zOf(gC, depth));
  const dgDC = diff(zOf(gD, depth), zOf(gC, depth));
  console.log(
    `    A vs C post-dilation: max ${(dgAC.maxAbs * 1000).toFixed(1)} um   rms ${(dgAC.rms * 1000).toFixed(1)} um   (pre-dilation rms ${(dAC.rms * 1000).toFixed(1)}) <- today's real error`,
  );
  console.log(
    `    B vs C post-dilation: max ${(dgBC.maxAbs * 1000).toFixed(1)} um   rms ${(dgBC.rms * 1000).toFixed(1)} um   <- residual after a 1/4096 step`,
  );
  console.log(
    `    D vs C post-dilation: max ${(dgDC.maxAbs * 1000).toFixed(1)} um   rms ${(dgDC.rms * 1000).toFixed(1)} um   <- residual after the DERIVED step`,
  );

  const c0 = Math.floor(A.cols * 0.05);
  const cols = Math.min(70, A.cols - c0);
  console.log("");
  profile("A (8-bit,  1/255) ", A, depth, c0, cols);
  profile("C (exact, 1/4096) ", C, depth, c0, cols);
}

const STEPOVER = Number(process.argv[2] ?? 0.4);
console.log(`relief depth precision probe    stepover ${STEPOVER} mm`);
for (const H of [3, 12, 25]) {
  const deg = ((Math.atan(H / 100) * 180) / Math.PI).toFixed(1);
  run(`RAMP  100 x 100 mm, rise ${H} mm  (slope ${deg} deg)`, ramp(100, 100, H), STEPOVER);
}
for (const R of [3, 12, 25]) {
  run(`DOME  hemisphere R=${R} mm`, hemisphere(R, 96, 192), STEPOVER);
}
