import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { postPrograms } from "../src/cam/postPrograms";
import { oneLine } from "../src/cam/postprocessors/base";
import { applyFile, parseRcam } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";

/**
 * A program prints text people type: the job, its notes, a toolpath's name, the
 * words of a text whose font isn't loaded. A G-code comment ends where the line
 * ends, so a line break inside that text used to put the rest of it on a line of
 * its own, where the machine runs it. Every one of them must stay on its line.
 */
const MARK = "G0 X777 Z-77.7";
const BREAKS: Record<string, string> = {
  "line feed": "\n",
  "carriage return": "\r",
  "Windows line end": "\r\n",
  "line separator": "\u2028",
  "paragraph separator": "\u2029",
  "next line": "\u0085",
  "form feed": "\f",
};

type Json = Record<string, any>;

function programs(file: string, change: (json: Json) => void): string[] {
  const json = JSON.parse(readFileSync(`examples/${file}`, "utf8")) as Json;
  change(json);
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  applyFile(doc, parseRcam(JSON.stringify(json)));
  return postPrograms(doc, "part", {}).programs.map((p) => p.gcode);
}

/** Lines a machine would run that hold the marked move. */
function live(program: string): string[] {
  return program
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .filter((l) => l.replace(/;.*$/, "").includes("-77.7"));
}

const nameAll = (j: Json, t: string): void => {
  for (const op of j.operations) op.name = t;
};

const PLACES: [string, string, (json: Json, text: string) => void][] = [
  ["the job", "inlay-coaster.rcam", (j, t) => (j.metadata = { job: t })],
  ["the revision", "inlay-coaster.rcam", (j, t) => (j.metadata = { revision: t })],
  ["the notes", "inlay-coaster.rcam", (j, t) => (j.metadata = { notes: t })],
  ["a mill toolpath's name", "flip-spacer-block.rcam", nameAll],
  ["a laser job's notes", "laser-coaster.rcam", (j, t) => (j.metadata = { notes: t })],
  ["a laser toolpath's name", "laser-coaster.rcam", nameAll],
  ["a tufting job's notes", "tufted-door-mat.rcam", (j, t) => (j.metadata = { notes: t })],
  ["a tufting toolpath's name", "tufted-door-mat.rcam", nameAll],
  ["the rotary axis", "tumbler-wrap.rcam", (j, t) => (j.rotary.wrapAxis = t)],
  ["words whose font isn't loaded", "vcarve-sign.rcam", (j, t) => {
    delete j.fonts;
    for (const e of j.entities) if (e.type === "text") Object.assign(e, { text: t, fontId: "not-installed" });
  }],
];

describe("typed text never leaves its G-code comment", () => {
  for (const [what, file, set] of PLACES)
    it(`${what}, at every kind of line break`, () => {
      for (const [name, br] of Object.entries(BREAKS)) {
        const out = programs(file, (j) => set(j, `first${br}${MARK}${br}last`));
        expect(out.length, name).toBeGreaterThan(0);
        for (const g of out) expect(live(g), name).toEqual([]);
        // The text is still there to read. (The rotary axis is a choice, not text.)
        if (what !== "the rotary axis") expect(out.join("\n"), name).toContain(`first ${MARK} last`);
      }
    });

  it("puts a name on one line and leaves an ordinary one alone", () => {
    expect(oneLine("Box panels — Profile  2")).toBe("Box panels — Profile  2");
    expect(oneLine("a \r\n\r\n b\n")).toBe("a b");
  });
});
