import { test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { lintGCode, buildLintContext } from "../src/cam/lint";
import { refsFromSeeds } from "../src/cam/regions";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";
test("smoke", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 20;
  doc.stockRect = { x: 0, y: 0, width: 200, height: 150 };
  const r = new RectEntity({ x: 50, y: 40 }, { x: 90, y: 70 });
  doc.add(r);
  doc.operations = [{
    id: "f1", name: "Flatten", type: "face", side: "inside", entityIds: [],
    faceTarget: "region", regions: refsFromSeeds(doc, [{ x: 70, y: 55 }]), faceTop: 3,
    diameter: 12, depth: 0, stepdown: 1.5, stepover: 0.6, feedrate: 2000, plungeRate: 500,
    spindleSpeed: 12000, safeZ: 8,
  } as CAMOperation];
  const g = generateGCode(doc.operations, doc);
  console.log(g.split("\n").filter((l) => !l.startsWith("(")).slice(0, 80).join("\n"));
  const findings = lintGCode(g, buildLintContext(doc, {}));
  console.log(JSON.stringify(findings.map((f: any) => [f.severity, f.code, f.message]), null, 1));
});
