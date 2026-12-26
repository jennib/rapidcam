// @vitest-environment happy-dom
/**
 * What a layer's name and a piece of lettering do to an exported file.
 *
 * The names went into the SVG as typed, so a layer called `Doors "A"` or `a<b` made a
 * file that opened as nothing. The lettering went out as SVG text in a font only RapidCAM
 * knows: on one line, neither centred nor mirrored.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { textToContours } from "../src/cam/textOutlines";
import { registerFontBytes } from "../src/core/fontManager";
import { exportDxf } from "../src/io/dxfExport";
import { importDxf } from "../src/io/dxfImport";
import { exportSvg } from "../src/io/svgExport";
import { importSvg } from "../src/io/svgImport";
import { CADDocument } from "../src/model/document";
import { type Entity, LineEntity, TextEntity } from "../src/model/entities";

let font = "";
beforeAll(async () => {
  const bytes = readFileSync("public/fonts/roboto-regular.woff");
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  font = (await registerFontBytes(buf as ArrayBuffer, "Roboto")).id;
});

function docWith(...es: Entity[]): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 }, "mm");
  for (const e of es) doc.add(e);
  return doc;
}

function box(
  ents: { bounds(): { min: { x: number; y: number }; max: { x: number; y: number } } }[],
) {
  const bs = ents.map((e) => e.bounds());
  return [
    Math.min(...bs.map((b) => b.min.x)),
    Math.min(...bs.map((b) => b.min.y)),
    Math.max(...bs.map((b) => b.max.x)),
    Math.max(...bs.map((b) => b.max.y)),
  ];
}

describe("a layer's name in an exported file", () => {
  it.each(['Doors "A" & B', "a<b>", "Découpe", "x\u0007y"])("%s opens again as SVG", (name) => {
    const doc = docWith(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    doc.layers[0].name = name;
    const { svg } = exportSvg(doc);
    expect(importSvg(svg).entities).toHaveLength(1);
    const g = new DOMParser().parseFromString(svg, "image/svg+xml").querySelector("g");
    expect(g?.getAttribute("inkscape:label")).toBe(name.replace("\u0007", ""));
  });

  it("holds nothing in a DXF that AutoCAD keeps for itself, or reads by its own language", () => {
    const doc = docWith(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    doc.layers[0].name = 'Découpe 1/2" <a>';
    expect(exportDxf(doc).dxf).toContain("\n8\nD\\U+00E9coupe 1_2_ _a_\n");
  });
});

describe("lettering in an exported file", () => {
  it.each(["left", "center", "right"] as const)(
    "lands where it is drawn, %s, on both lines",
    (align) => {
      const text = new TextEntity("ONE\nTHREE", font, 10, { x: 80, y: 60 }, 0.3, undefined, align);
      const drawn = textToContours(text);
      const xs = drawn.flatMap((c) => c.points.map((p) => p.x));
      const ys = drawn.flatMap((c) => c.points.map((p) => p.y));
      const want = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      const back = importSvg(exportSvg(docWith(text)).svg).entities;
      expect(back.length).toBe(drawn.length);
      const dxf = importDxf(exportDxf(docWith(text)).dxf).entities;
      for (const ents of [back, dxf])
        for (const [i, v] of box(ents).entries()) expect(v).toBeCloseTo(want[i], 2);
    },
  );

  it("keeps its lines apart, and says so, when the font is missing", () => {
    const doc = docWith(new TextEntity("ONE\nTWO", "no-such-font", 10, { x: 50, y: 50 }));
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    const { svg, warnings } = exportSvg(doc);
    expect(svg.match(/<tspan/g)).toHaveLength(2);
    expect(warnings.join()).toMatch(/1 text exported as plain text/);
    const { dxf } = exportDxf(doc);
    expect(dxf.match(/^TEXT$/gm)).toHaveLength(2);
    // Every record is a number, then its value: a line break in the text upsets the pairs.
    const rows = dxf.trimEnd().split("\n");
    for (let i = 0; i < rows.length; i += 2) expect(rows[i]).toMatch(/^\s*\d+$/);
    expect(importDxf(dxf).entities.some((e) => e instanceof LineEntity)).toBe(true);
  });
});
