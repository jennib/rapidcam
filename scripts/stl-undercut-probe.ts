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
import { type Tri, binarySTL, hemisphere, overhangBlock, sphere } from "../test/stlFixtures";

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

/**
 * Draw the map. A fraction and a mean can both be right while the field is the
 * wrong SHAPE, and the whole claim here is about shape: an undercut should be a
 * plateau with a hard edge, and a sphere a smooth radial ramp. Counting red
 * pixels in a test cannot tell those apart, so look at them.
 */
function draw(name: string, tris: Tri[], cols = 56): void {
  const hf = stlHeightfield(parseSTL(binarySTL(tris)), { up: "+Z", scale: 1, quality: "standard" });
  const zRange = hf.zMaxMM - hf.zMinMM || 1;
  const ramp = " .:-=+*#%@";
  const step = Math.max(1, Math.floor(hf.width / cols));
  console.log(`
${name} — fill depth, ${ramp[0]}=none ${ramp[ramp.length - 1]}=${zRange.toFixed(1)}mm`);
  for (let r = 0; r < hf.height; r += step * 2) {
    let line = "";
    for (let c = 0; c < hf.width; c += step) {
      const t = Math.min(1, hf.plinthMM[r * hf.width + c] / zRange);
      line += ramp[Math.min(ramp.length - 1, Math.round(t * (ramp.length - 1)))];
    }
    console.log(`  |${line}|`);
  }
}

const rows: Report[] = [
  report("hemisphere on its disc (nothing lost)", hemisphere(20, 48, 96)),
  report("sphere (inherent, diffuse)", sphere(20, 48, 96)),
  report("stepped block, lip 0 (control: no undercut)", overhangBlock(0)),
  report("overhang, 1mm lip", overhangBlock(1)),
  report("overhang, 3mm lip", overhangBlock(3)),
  report("overhang, 6mm lip", overhangBlock(6)),
];

/**
 * The two facts this probe cannot be wrong about, asserted before anything is
 * printed. A map that reads empty everywhere still produces a table that looks
 * like a measurement — and reading nothing is exactly how a broken reader fails.
 */
function assertBaseline(rs: Report[]): void {
  const control = rs.find((r) => r.name.includes("control"));
  const undercut = rs.find((r) => r.name.includes("6mm lip"));
  if (!control || !undercut) throw new Error("BASELINE FAILED: the control rows are missing.");
  if (control.affected !== 0 || control.worstMM !== 0)
    throw new Error(
      `BASELINE FAILED: the no-overhang control reports ${(control.affected * 100).toFixed(1)}% ` +
        `of cells filled to ${control.worstMM.toFixed(2)}mm. A plain stepped block has no ` +
        `undercut, so the map is reading the STEP rather than the overhang.`,
    );
  if (undercut.affected < 0.1 || undercut.worstMM < 1)
    throw new Error(
      `BASELINE FAILED: a 6mm overhang reports only ${(undercut.affected * 100).toFixed(1)}% ` +
        `of cells at ${undercut.worstMM.toFixed(2)}mm. The map reads nothing where there is ` +
        `certainly something, so it is the reader that is broken, not the rasteriser.`,
    );
}

assertBaseline(rows);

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

draw("SPHERE (should be a smooth radial ramp — inherent, not a lost feature)", sphere(20, 48, 96));
draw("OVERHANG, 3mm lip (should be a flat plateau with a hard edge)", overhangBlock(3));
draw("STEPPED BLOCK, no lip (control — should be blank)", overhangBlock(0));
