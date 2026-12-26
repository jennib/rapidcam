/**
 * Tiles of a job whose Z zero is on the machine's bed.
 *
 * The splitter took "below Z0" for "cutting". With zero on the bed the whole board is above
 * Z0, so a job was refused as cutting nothing, unless it cut a little past the board: then
 * only that last pass was kept, and each tile plunged through the full thickness in one go.
 */
import { expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { type StitchGCodeOptions, stitchGCode } from "../src/cam/stitch";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument, resolveOrigin } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

function tiles(z: "top" | "bed", over: Partial<StitchGCodeOptions> = {}): string[] {
  const doc = new CADDocument({ width: 300, height: 100 }, "mm");
  doc.stockThickness = 12;
  doc.origin = { ...doc.origin, z };
  const id = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 280, y: 80 })).id;
  doc.operations.push({
    ...DEFAULTS,
    ...{ id: "o", name: "Job", type: "profile", side: "outside", entityIds: [id] },
    ...{ diameter: 6, depth: -12.3, stepdown: 3 },
  } as CAMOperation);
  const surfaceZ = resolveOrigin(doc).zOffset;
  const gcode = generateGCode(doc.operations, doc);
  return stitchGCode(gcode, { tileW: 160, tileH: 200, surfaceZ, ...over }).tiles.map(
    (t) => t.gcode,
  );
}

/** The program with every Z lowered by the board's thickness: zero back on top. */
const lowered = (gcode: string) =>
  gcode.replace(
    /^(G[0123] .*?Z)(-?[\d.]+)/gm,
    (_, head, z) => head + Number((Number(z) - 12).toFixed(3)),
  );

test("a tile is the same with zero on the bed as on top, only higher", () => {
  const bed = tiles("bed");
  expect(bed).toHaveLength(2);
  const depths = [
    ...new Set([...bed[0].matchAll(/^G1 .*?Z(-?[\d.]+)/gm)].map((m) => Number(m[1]))),
  ];
  expect(depths).toEqual([9, 6, 3, 0, -0.3]);
  // The motion only: the header says where zero is.
  const motion = (g: string) => g.split("\n").filter((l) => /^G[0123] /.test(l));
  expect(bed.map(lowered).map(motion)).toEqual(tiles("top").map(motion));
});

test("registration holes go into the board from its top, not from the bed", () => {
  const over = { registration: "both", toolpathMargin: 10 } as Partial<StitchGCodeOptions>;
  const [bed, top] = [tiles("bed", over), tiles("top", over)];
  expect(top[0].length).toBeGreaterThan(tiles("top")[0].length); // control: there are holes
  const motion = (g: string) => g.split("\n").filter((l) => /^G[0123] /.test(l));
  expect(bed.map(lowered).map(motion)).toEqual(top.map(motion));
});

test("one unbroken run of many moves, as a relief posts, can be tiled", () => {
  const lines = ["G0 Z5", "G0 X0 Y0", "G1 Z-1 F300"];
  for (let i = 1; i <= 300_000; i++)
    lines.push(`G1 X${(i % 2000) / 10} Y${(i / 3000).toFixed(3)} Z${i % 2 ? -1 : -1.5}`);
  const { tiles: cut } = stitchGCode([...lines, "G0 Z5"].join("\n"), { tileW: 500, tileH: 60 });
  expect(cut).toHaveLength(2);
  expect(cut[0].gcode.split("\n").length).toBeGreaterThan(150_000);
});
