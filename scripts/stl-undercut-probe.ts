/**
 * "How do I know this STL has an undercut the height map is quietly filling in?"
 *
 * `plinthRatio` already answers a NEARBY question — how much of the carved solid
 * is material the cutter cannot get under — and warns at 10%. What it cannot do
 * is say WHERE, and this probe is about whether that distinction matters or is
 * pedantry.
 *
 * The per-cell number the map would need already exists: `computeHeightfield`
 * builds `zbot` (the model's underside at each cell) beside `zbuf`, uses it for
 * the ratio, and throws it away. Only the scalar is returned.
 *
 * So: for shapes with the SAME kind of problem at different concentrations,
 * compare the one scalar against what a map would show.
 *
 * Run: npx tsx scripts/stl-undercut-probe.ts
 */
import { PLINTH_WARN, stlHeightfield } from "../src/cam/stlHeightfield";
import { parseSTL } from "../src/io/stlImport";
import { type Tri, binarySTL, hemisphere, sphere } from "../test/stlFixtures";

/** An axis-aligned box as 12 triangles. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Tri[] {
  const v = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const q = (a: number, b: number, c: number, d: number): Tri[] => [
    [...v[a], ...v[b], ...v[c]],
    [...v[a], ...v[c], ...v[d]],
  ];
  return [
    ...q(0, 3, 2, 1), // bottom
    ...q(4, 5, 6, 7), // top
    ...q(0, 1, 5, 4),
    ...q(1, 2, 6, 5),
    ...q(2, 3, 7, 6),
    ...q(3, 0, 4, 7),
  ];
}

/**
 * A narrow pillar carrying a wide cap: the classic undercut. From above the cap
 * hides the air beside the pillar, and a 3-axis carve fills that air in solid —
 * the model's defining feature, silently gone.
 *
 * `lip` is how far the cap overhangs on each side. At 0 it is a plain stepped
 * block with no undercut at all, which is the control.
 */
function mushroom(lip: number): Tri[] {
  return [...box(20 - lip, 20 - lip, 10, 40 + lip, 40 + lip, 20), ...box(20, 20, 0, 40, 40, 10)];
}

interface Report {
  name: string;
  plinth: number;
  /** Cells carrying ANY plinth, over cells the model covers. */
  affected: number;
  /** Deepest single-cell plinth, mm — the worst local error. */
  worstMM: number;
  /** Plinth over the cells that HAVE it: how concentrated the damage is. */
  localMM: number;
}

/**
 * Re-derive the per-cell plinth the rasteriser computes internally, so this can
 * compare "the scalar that ships" against "the map that does not".
 */
function report(name: string, tris: Tri[]): Report {
  const mesh = parseSTL(binarySTL(tris));
  const hf = stlHeightfield(mesh, { up: "+Z", scale: 1, quality: "standard" });
  const minH = hf.zMinMM;

  // Read the SHIPPED map rather than a second copy of the same arithmetic: this
  // probe measured these numbers before `plinthMM` existed, so reproducing them
  // from the field the rasteriser now returns is what validates the wiring.
  let covered = 0;
  let affected = 0;
  let sum = 0;
  const EPS = 1e-6 * (hf.zMaxMM - minH);
  for (let i = 0; i < hf.plinthMM.length; i++) {
    if (hf.gray[i] === 0 && hf.coverage[i] === 0) continue; // nothing covers it
    covered++;
    const d = hf.plinthMM[i];
    if (d > EPS) {
      affected++;
      sum += d;
    }
  }
  const worst = hf.plinthWorstMM;
  return {
    name,
    plinth: hf.plinthRatio,
    affected: covered > 0 ? affected / covered : 0,
    worstMM: worst,
    localMM: affected > 0 ? sum / affected : 0,
  };
}

const rows: Report[] = [
  report("hemisphere on its disc (nothing lost)", hemisphere(20, 48, 96)),
  report("sphere (inherent, diffuse)", sphere(20, 48, 96)),
  report("stepped block, lip 0 (control: no undercut)", mushroom(0)),
  report("mushroom, 1mm lip", mushroom(1)),
  report("mushroom, 3mm lip", mushroom(3)),
  report("mushroom, 6mm lip", mushroom(6)),
];

console.log(`plinth warns at ${(PLINTH_WARN * 100).toFixed(0)}%\n`);
console.log(
  `${"shape".padEnd(44)} ${"plinth".padStart(8)} ${"warns".padStart(6)} ${"cells hit".padStart(10)} ${"worst".padStart(9)} ${"mean|hit".padStart(9)}`,
);
console.log("-".repeat(92));
for (const r of rows) {
  console.log(
    `${r.name.padEnd(44)} ${`${(r.plinth * 100).toFixed(1)}%`.padStart(8)} ` +
      `${(r.plinth >= PLINTH_WARN ? "YES" : "no").padStart(6)} ` +
      `${`${(r.affected * 100).toFixed(1)}%`.padStart(10)} ` +
      `${`${r.worstMM.toFixed(2)}mm`.padStart(9)} ${`${r.localMM.toFixed(2)}mm`.padStart(9)}`,
  );
}
