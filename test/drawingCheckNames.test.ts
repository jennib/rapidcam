import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkProgram, summarize } from "../src/cam/drawingCheck";
import { generateGCode } from "../src/cam/gcode";
import { applyFile, parseRcam } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";

// A program spells a name in plain ASCII: "—" is "-" and "⌀" is "dia". The check
// looks a toolpath up by name, so it has to spell it the same way. It only knew
// about "°", and called every toolpath of a generated box "not in the program".
it.each(["Box panels — Profile (outside)", "Hole ⌀5.5 — Drill", "45° “deep” × 2…", "two\nlines"])(
  "the drawing check finds a toolpath called %j",
  (name) => {
    const doc = new CADDocument({ width: 300, height: 200 }, "mm");
    applyFile(doc, parseRcam(readFileSync("examples/mounting-plate-cam.rcam", "utf8")));
    for (const [i, op] of doc.operations.entries()) op.name = `${name} ${i}`;
    const s = summarize(checkProgram(doc, generateGCode(doc.operations, doc, {})));
    expect(s.judged).toBe(doc.operations.length);
    expect(s.findings).toEqual([]);
  },
);
