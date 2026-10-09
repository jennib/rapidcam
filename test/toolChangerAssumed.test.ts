// @vitest-environment happy-dom
/**
 * "Automatic tool changer" is ON until the owner says otherwise, and that is a
 * guess. It is the right guess for the few machines that have one and the wrong
 * one for most hobby routers: the program starts `T1 M6`, and a GRBL controller
 * stops on that line with "error:20" — to a newcomer, a refusal with nothing to
 * connect it to a setting.
 *
 * The default is deliberately NOT flipped. The two mistakes are different sizes: a
 * program posted without a tool change for a machine that has one cuts with the
 * wrong tool, while one posted with it for a machine that has none stops. So this
 * says so instead, once, until Machine Settings has been saved.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { postPrograms } from "../src/cam/postPrograms";
import type { CAMOperation } from "../src/cam/types";
import { getHasToolChanger, isToolChangerAssumed, setHasToolChanger } from "../src/core/prefs";
import { StorageKeys } from "../src/core/storageKeys";
import { en } from "../src/i18n/locales/en";
import { es } from "../src/i18n/locales/es";
import { fr } from "../src/i18n/locales/fr";
import { zh } from "../src/i18n/locales/zh";
import { applyFile, type RcamFile } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";

const CODE = "tool-changer-assumed";

function plainDoc(): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 });
  const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 10));
  const op: CAMOperation = {
    id: "o1",
    name: "Profile",
    type: "profile",
    side: "outside",
    entityIds: [c.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
  };
  doc.operations.push(op);
  return doc;
}

const lint = (program: string, assumed: boolean | undefined, doc = plainDoc()) =>
  lintGCode(program, buildLintContext(doc, { toolChangerAssumed: assumed }));
const finding = (fs: ReturnType<typeof lint>) => fs.find((f) => f.code === CODE);

describe("the rule", () => {
  const withM6 = ["G21", "G90", "", "T1 M6 ; tool change", "M3 S18000", "G0 Z5"].join("\n");

  it("warns, on the line, when the program changes tool and the setting was never chosen", () => {
    const f = finding(lint(withM6, true));
    expect(f?.severity).toBe("warning");
    expect(f?.line).toBe(4);
    expect(f?.params).toEqual({ line: 4 });
  });

  it("says nothing once the owner has answered", () => {
    expect(finding(lint(withM6, false))).toBeUndefined();
    expect(finding(lint(withM6, undefined))).toBeUndefined();
  });

  it("says nothing about a program that does not ask for a tool change", () => {
    const manual = ["G21", "G90", "; *** Manual tool change to T2 ***", "M3 S18000"].join("\n");
    expect(finding(lint(manual, true))).toBeUndefined();
  });

  it("does not count an M6 that is only in a comment", () => {
    const commented = ["G21", "; T1 M6 ; tool change", "G0 Z5"].join("\n");
    expect(finding(lint(commented, true))).toBeUndefined();
  });

  it("recognises M06 and not the other M-codes that start with 6", () => {
    expect(finding(lint(["T1 M06", "G0 Z5"].join("\n"), true))).toBeDefined();
    for (const other of ["M60", "M61", "M600"]) {
      expect(finding(lint([other, "G0 Z5"].join("\n"), true)), other).toBeUndefined();
    }
  });

  it("is a mill rule: a laser has no tool change", () => {
    const doc = plainDoc();
    doc.machineKind = "laser";
    expect(finding(lint(withM6, true, doc))).toBeUndefined();
  });

  it("names the control it sends you to, in every language", () => {
    // A note that points at a label that does not exist is worse than none.
    for (const [loc, d] of [
      ["en", en],
      ["es", es],
      ["fr", fr],
      ["zh", zh],
    ] as const) {
      const label = d.machineSettings.autoToolChanger;
      const msg = (d.lintFindings as unknown as Record<string, string>)[CODE];
      expect(msg, `${loc} has the message`).toBeTruthy();
      expect(msg, `${loc} quotes the real label`).toContain(label);
      expect(msg, `${loc} keeps the line number`).toContain("{line}");
    }
  });
});

describe("the preference", () => {
  beforeEach(() => localStorage.clear());

  it("is assumed until Machine Settings has been saved, and the default is still yes", () => {
    expect(isToolChangerAssumed()).toBe(true);
    expect(getHasToolChanger()).toBe(true);
  });

  it("is an answer once saved, whichever way it was answered", () => {
    setHasToolChanger(true);
    expect(isToolChangerAssumed()).toBe(false);
    localStorage.clear();
    setHasToolChanger(false);
    expect(isToolChangerAssumed()).toBe(false);
    expect(getHasToolChanger()).toBe(false);
  });

  it("still says so when storage is unavailable (private window): unknown is not an answer", () => {
    const real = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage is disabled");
      },
    });
    try {
      expect(isToolChangerAssumed()).toBe(true);
      expect(getHasToolChanger()).toBe(true);
    } finally {
      if (real) Object.defineProperty(window, "localStorage", real);
    }
  });

  it("reads the same key the setting is saved under", () => {
    localStorage.setItem(StorageKeys.hasToolChanger, "1");
    expect(isToolChangerAssumed()).toBe(false);
  });
});

describe("the posting path carries it to every program", () => {
  const file = (name: string) =>
    JSON.parse(readFileSync(`examples/${name}.rcam`, "utf8")) as RcamFile;
  const load = (name: string) => {
    const doc = new CADDocument({ width: 10, height: 10 });
    applyFile(doc, file(name));
    return doc;
  };
  const opts = { postProcessor: "grbl", hasToolChanger: true };

  // One example per route postPrograms takes: flat, flip (two programs), inlay (two).
  const routes: [string, string, number][] = [
    ["flat", "mounting-plate-cam", 1],
    ["flip", "flip-spacer-block", 2],
    ["inlay", "inlay-coaster", 2],
  ];
  for (const [route, example, programs] of routes) {
    it(`${route}: every program is flagged when assumed, none when answered`, () => {
      const assumed = postPrograms(load(example), "job", { ...opts, toolChangerAssumed: true });
      expect(assumed.programs).toHaveLength(programs);
      for (const p of assumed.programs) {
        expect(finding(p.lint), `${p.name} flagged`).toBeDefined();
      }
      const answered = postPrograms(load(example), "job", { ...opts, toolChangerAssumed: false });
      for (const p of answered.programs) {
        expect(finding(p.lint), `${p.name} not flagged`).toBeUndefined();
      }
    });
  }

  it("rotary: flagged too", () => {
    const out = postPrograms(load("rotary-spiral-dowel"), "job", {
      ...opts,
      toolChangerAssumed: true,
    });
    expect(out.programs.length).toBeGreaterThan(0);
    for (const p of out.programs) expect(finding(p.lint), p.name).toBeDefined();
  });
});

describe("no lint context is built without it", () => {
  // The silent-migration trap: a widened options bag leaves the one caller that was
  // not updated saying nothing, and nothing reddens. So walk the callers.
  const read = (p: string) => readFileSync(p, "utf8");

  it("every lint context the export service builds is given the tool-changer flag", () => {
    // Counted per site, not "somewhere in the file": that file builds two contexts, and
    // one unflagged site would pass a presence check while its export said nothing.
    const text = read("src/ui/camBar/camExportService.ts");
    const sites = text.split("buildLintContext(").length - 1;
    const flagged = text.split("toolChangerAssumed: isToolChangerAssumed()").length - 1;
    expect(sites).toBeGreaterThanOrEqual(2);
    expect(flagged).toBe(sites);
  });

  it("postPrograms passes the flag through its shared lint options", () => {
    expect(read("src/cam/postPrograms.ts")).toContain(
      "toolChangerAssumed: opts.toolChangerAssumed",
    );
  });

  it("postPrograms builds its lint options once, so a program cannot miss one", () => {
    const text = read("src/cam/postPrograms.ts");
    expect(text).not.toMatch(/buildLintContext\(doc,\s*\{\s*bed:/);
  });

  it("the options built from preferences carry the flag", () => {
    expect(read("src/ui/camBar/gcodeOptions.ts")).toContain(
      "toolChangerAssumed: isToolChangerAssumed()",
    );
  });
});
