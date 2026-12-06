import { expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { fitLineLength, MAX_GCODE_LINE } from "../src/cam/lineLength";
import { postPrograms } from "../src/cam/postPrograms";
import type { CAMOperation } from "../src/cam/types";
import { sendToGsender } from "../src/io/gsender";
import { sendToNcsender } from "../src/io/ncsender";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

// grblHAL counts comments toward its line buffer and answers error:11 past it,
// and ncSender passes comments through. A ~520-character `; Notes:` header
// stopped a real job that way. The cap is applied where a program LEAVES the
// app, not in the generators: RapidCAM's own readers (pre-flight lint, the cut
// oracle) parse the generators' one-line comments.

const NOTES =
  "From the cabinet design: plywood 18 mm sheet 2, 11 parts. The nesting view's top edge is the back of the sheet (Y+). " +
  "Holes are drilled and dados pocketed while the parts are still held, then the parts are profiled out with tabs. " +
  "Parts nested against the sheet edge make the profile run off the sheet there; that is the bit cutting air past the " +
  "factory edge. Feeds and speeds are starting points - check tools, depths and the origin before cutting.";

function notedDoc(): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 });
  const r = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 50 }));
  doc.metadata = { job: "Basement Kitchen", revision: "", notes: NOTES };
  const op: CAMOperation = {
    id: "p",
    name: "cut",
    type: "profile",
    entityIds: [r.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 3,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -2,
    stepdown: 2,
    stepover: 0.4,
  };
  doc.operations = [op];
  return doc;
}

function commentText(g: string): string {
  return g
    .split("\n")
    .filter((l) => l.startsWith(";"))
    .map((l) => l.slice(1).trim())
    .join(" ");
}

function expectCapped(g: string): void {
  expect(g).toMatch(/^G1 /m); // a real program, so the cap below means something
  expect(g.split("\n").filter((l) => l.length > MAX_GCODE_LINE)).toEqual([]);
  // Nothing is lost: the wrapped comment lines still read as the whole note.
  expect(commentText(g)).toContain(`Notes: ${NOTES}`);
}

/** A fake fetch that answers every route OK and keeps the request bodies. */
function recordingFetch() {
  const bodies: { url: string; body: unknown }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    bodies.push({ url, body: init?.body });
    return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" } as Response;
  };
  return { fetch, bodies };
}

async function field(body: unknown, name: string): Promise<string> {
  return await ((body as FormData).get(name) as Blob).text();
}

test("control: the generator itself still writes the note on one long line", () => {
  // The lint and the cut oracle read that line; this is what makes the exit cap
  // below necessary, and proves the fixture really carries an over-long line.
  const g = generateGCode(notedDoc().operations, notedDoc());
  expect(g.split("\n").some((l) => l.length > MAX_GCODE_LINE)).toBe(true);
});

test("Send to ncSender uploads a program with every line within the cap", async () => {
  const doc = notedDoc();
  const { fetch, bodies } = recordingFetch();
  const res = await sendToNcsender("localhost:8090", "job", generateGCode(doc.operations, doc), fetch);
  expect(res.ok).toBe(true);
  const upload = bodies.find((b) => b.url.endsWith("/api/gcode-files"))!;
  expectCapped(await field(upload.body, "file"));
});

test("Send to gSender uploads a program with every line within the cap", async () => {
  const doc = notedDoc();
  const { fetch, bodies } = recordingFetch();
  const res = await sendToGsender("localhost:8000", "job", generateGCode(doc.operations, doc), fetch);
  expect(res.ok).toBe(true);
  const upload = bodies.find((b) => b.url.endsWith("/api/file"))!;
  expectCapped(await field(upload.body, "gcode"));
});

test("the CLI/MCP post writes programs within the cap, linted as generated", () => {
  const { programs } = postPrograms(notedDoc(), "job");
  expect(programs.length).toBe(1);
  expectCapped(programs[0].gcode);
});

test("an unbroken word longer than a line is hard-split, not left long", () => {
  const word = "x".repeat(200);
  const out = fitLineLength(`; ${word}`);
  for (const l of out.split("\n")) expect(l.length).toBeLessThanOrEqual(MAX_GCODE_LINE);
  expect(out.replace(/[;\s]/g, "")).toBe(word);
});

test("a code line keeps its words; its long comment moves above it", () => {
  const comment = "change to the quarter-inch compression bit and re-zero Z on the spoilboard before continuing";
  const out = fitLineLength(`M0 ; ${comment}`).split("\n");
  expect(out.at(-1)).toBe("M0");
  expect(out.slice(0, -1).every((l) => l.startsWith("; ") && l.length <= MAX_GCODE_LINE)).toBe(true);
  expect(commentText(out.join("\n"))).toBe(comment);
});

test("a parenthesised comment line wraps as parenthesised lines", () => {
  const out = fitLineLength(`(${"note ".repeat(40).trim()})`).split("\n");
  expect(out.length).toBeGreaterThan(1);
  for (const l of out) {
    expect(l).toMatch(/^\(.*\)$/);
    expect(l.length).toBeLessThanOrEqual(MAX_GCODE_LINE);
  }
});

test("short lines and long code without a comment are left alone", () => {
  const prog = "G21 ; metric\nG1 X1 Y2 F1000";
  expect(fitLineLength(prog)).toBe(prog);
  const longCode = `G1 ${"X1.234 ".repeat(15).trim()}`;
  expect(fitLineLength(longCode)).toBe(longCode);
});
