/**
 * Pre-flight (lintGCode) cost on a heavy nest, in Node: 40 plates × 4 holes,
 * the cutout FIRST so every later operation is a containment candidate, 11
 * operations. Measured at ~11 s on 2026-09-12 (memory: preflight cost on big
 * nests). Prints the MIN of N runs in one process: on this machine only the
 * minimum is stable.
 *
 * Run:     npx tsx scripts/preflight-bench.ts [runs]
 * Profile: node --cpu-prof --cpu-prof-dir=<dir> --import tsx scripts/preflight-bench.ts 1
 */
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

function op(id: string, over: Partial<CAMOperation>): CAMOperation {
  return {
    ...DEFAULTS,
    id,
    name: id,
    type: "profile",
    side: "outside",
    entityIds: [],
    depth: -12,
    ...over,
  } as CAMOperation;
}

function heavyNest(): CADDocument {
  const doc = new CADDocument({ width: 1220, height: 1220 });
  doc.stockThickness = 12;
  const plates: string[] = [];
  const holes: string[][] = [[], [], [], []];
  for (let i = 0; i < 40; i++) {
    const x = 20 + (i % 8) * 145;
    const y = 20 + Math.floor(i / 8) * 230;
    plates.push(doc.add(new RectEntity({ x, y }, { x: x + 120, y: y + 200 })).id);
    const corners = [
      [x + 20, y + 20],
      [x + 100, y + 20],
      [x + 100, y + 180],
      [x + 20, y + 180],
    ];
    for (const [k, [cx, cy]] of corners.entries()) {
      holes[k].push(doc.add(new CircleEntity({ x: cx, y: cy }, 4)).id);
    }
  }
  doc.operations.push(
    op("cutout", { entityIds: plates }),
    ...holes.map((ids, k) => op(`drill-${k}`, { type: "drill", entityIds: ids, depth: -12 })),
    ...holes.map((ids, k) => op(`hole-profile-${k}`, { side: "inside", entityIds: ids, depth: -12 })),
    op("pocket-a", { type: "pocket", side: "inside", entityIds: holes[0], depth: -3 }),
    op("pocket-b", { type: "pocket", side: "inside", entityIds: holes[1], depth: -3 }),
  );
  return doc;
}

{
  const runs = Number(process.argv[2] ?? 5);
  const doc = heavyNest();
  console.log(`${doc.entities.length} entities, ${doc.operations.length} operations`);
  let min = Infinity;
  let findings = 0;
  for (let r = 0; r < runs; r++) {
    const t = performance.now();
    findings = lintGCode("", buildLintContext(doc)).length;
    min = Math.min(min, performance.now() - t);
  }
  console.log(`lintGCode: min ${min.toFixed(0)} ms of ${runs}; ${findings} findings`);
}
