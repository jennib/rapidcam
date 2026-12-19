/**
 * Post-processor plugins (plugin API 2): the dialect, the translator, the post
 * check, and installing and running posts through the Node sandbox
 * (cli/pluginVm.ts, which shares the checks and the formatter with the browser
 * worker). The browser sandbox itself is driven in e2e/plugins.e2e.ts.
 *
 * The "breaks the rule" tests are the mutation checks the post check promises:
 * each one hands it a program that breaks exactly one rule and requires that
 * rule's finding.
 */

import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { postRcamText } from "../cli/core";
import { checkPluginSource } from "../cli/pluginCheck";
import { vmPluginSandbox } from "../cli/pluginVm";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { checkPostedProgram } from "../src/cam/postCheck";
import {
  controllerShortName,
  findPluginController,
  millControllers,
} from "../src/cam/postprocessors/controllers";
import {
  checkDialect,
  formatNumber,
  formatProgram,
  type PostDialect,
  PostDialectError,
  readGrblProgram,
} from "../src/cam/postprocessors/dialect";
import { applyFile } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { checkDefinition, checkManifest, PluginDefinitionError } from "../src/plugins/definition";
import { PluginManager } from "../src/plugins/manager";
import { POST_TEST_JOBS } from "../src/plugins/postTestJobs";
import { memoryPluginStore } from "../src/plugins/store";
import { renderPostTestJobs } from "../scripts/build-post-test-jobs";

const MACH3 = readFileSync("public/plugins/mach3-post.js", "utf8");
const MACH3_ID = "plugin:rapidcam.mach3-post/mach3";
const JOB = POST_TEST_JOBS[0].gcode;
const CUSTOM = { customStart: "G54", customEnd: "G53 G0 Z0" };

const dialect = (raw: Record<string, unknown> = {}): PostDialect => checkDialect(raw, "post");
const mach3Like = dialect({ comments: "parentheses", decimals: 4, lineNumbers: { start: 10, step: 10 }, modalMotion: true });

/** A post plugin file with one post, `post` spliced into its object. */
function postFile(post: string, api = 2): string {
  return `definePlugin({
  id: "test.post", name: "Test post", version: "1.0.0", api: ${api},
  posts: [{ id: "p", name: "P", description: "test", ${post} }],
});`;
}

const managers: PluginManager[] = [];
function manager(timeoutMs?: number): PluginManager {
  const sb = vmPluginSandbox(timeoutMs);
  const m = new PluginManager(memoryPluginStore(), () => sb);
  managers.push(m);
  return m;
}
afterEach(async () => {
  for (const m of managers.splice(0)) for (const p of m.list()) await m.uninstall(p.manifest.id);
});

const millExamples = readdirSync("examples")
  .filter((f) => f.endsWith(".rcam"))
  .map((f) => ({ f, j: JSON.parse(readFileSync(`examples/${f}`, "utf8")) }))
  .filter(({ j }) => (j.operations ?? []).length > 0 && !String(j.machineKind ?? "mill").startsWith("laser") && j.machineKind !== "tufting");

const codes = (fs: { code: string }[]) => fs.map((f) => f.code);

describe("the translator", () => {
  test("a dialect with GRBL's defaults prints every mill example back byte for byte", () => {
    // The reader loses nothing: every line becomes an event and prints back as it was.
    // The one change a post makes on purpose is non-ASCII in comments (a person's
    // notes, an op name), which becomes "?", so those lines are compared without it.
    const ascii = (l: string) => l.replace(/[^\x20-\x7e]/g, "?");
    let programs = 0;
    for (const { f, j } of millExamples) {
      for (const p of postRcamText(JSON.stringify(j), "t", { ...CUSTOM, hasToolChanger: true }).programs) {
        const out = formatProgram(readGrblProgram(p.gcode, CUSTOM), dialect());
        expect(out, `${f} ${p.name}`).toEqual(p.gcode.replace(/\n$/, "").split("\n").map(ascii));
        programs++;
      }
    }
    expect(programs).toBeGreaterThan(15);
  });

  test("every mill example, in a Mach3-like dialect, passes the post check", () => {
    for (const { f, j } of millExamples) {
      if (j.rotary || f.includes("rotary")) continue;
      for (const tc of [true, false]) {
        for (const p of postRcamText(JSON.stringify(j), "t", { ...CUSTOM, hasToolChanger: tc }).programs) {
          const out = formatProgram(readGrblProgram(p.gcode, CUSTOM), mach3Like).join("\n");
          expect(checkPostedProgram(p.gcode, out, "P"), `${f} ${p.name}`).toEqual([]);
        }
      }
    }
  });

  test("the custom start and end blocks pass through as the person wrote them", () => {
    const out = formatProgram(readGrblProgram(JOB, CUSTOM), mach3Like);
    expect(out.some((l) => /^N\d+ G54$/.test(l))).toBe(true);
    expect(out.some((l) => /^N\d+ G53 G0 Z0$/.test(l))).toBe(true);
  });

  test("numbers, comments, line numbers and modal motion follow the dialect", () => {
    expect(formatNumber(1.5, dialect({ decimals: 4, trailingZeros: true }))).toBe("1.5000");
    expect(formatNumber(-0.5, dialect({ leadingZero: false }))).toBe("-.5");
    expect(formatNumber(-0.0001, dialect())).toBe("0");
    const out = formatProgram(readGrblProgram(JOB, CUSTOM), mach3Like);
    expect(out.filter((l) => l.includes(";"))).toEqual([]);
    expect(out.some((l) => l.startsWith("(Post-processor: "))).toBe(true);
    const numbered = out.filter((l) => /^N\d+/.test(l)).map((l) => Number(/^N(\d+)/.exec(l)![1]));
    expect(numbered[0]).toBe(10);
    expect(numbered.every((n, i) => i === 0 || n === numbered[i - 1] + 10)).toBe(true);
    // A repeated G1 is left out: two feed moves in a row, the second has no G word.
    expect(out.some((l) => /^N\d+ X[\d.-]+ Y/.test(l))).toBe(true);
  });

  test("the header names the plugin post, not GRBL", () => {
    const out = formatProgram(readGrblProgram(JOB), dialect(), { postLabel: "Mach3 (plugin x 1.0.0)" });
    expect(out).toContain("; Post-processor: Mach3 (plugin x 1.0.0)");
    expect(out.join("\n")).not.toContain("Post-processor: grbl");
  });

  test("blocks replace the lines they name and fill their placeholders", () => {
    const d = dialect({ blocks: { toolChange: ["T[T] M6", "G4 P2"], spindleOn: "M3 S[S]", programEnd: ["M5", "M30"] } });
    const out = formatProgram(readGrblProgram(POST_TEST_JOBS[1].gcode, CUSTOM), d);
    expect(out).toContain("T2 M6");
    expect(out).toContain("M3 S18000");
    expect(out[out.length - 1]).toBe("M30");
  });
});

describe("checking a dialect", () => {
  const refuses = (raw: Record<string, unknown>, msg: RegExp) =>
    expect(() => checkDialect(raw, "post")).toThrow(msg);

  test("a post's own lines may not move the machine or change what numbers mean", () => {
    refuses({ blocks: { toolChange: ["G0 Z50", "T[T] M6"] } }, /word Z|G0/);
    refuses({ blocks: { programStart: ["G28"] } }, /G28/);
    refuses({ blocks: { programStart: ["G20"] } }, /G20/);
    refuses({ blocks: { programStart: ["G91"] } }, /G91/);
    refuses({ blocks: { programStart: ["G55"] } }, /G55/);
    refuses({ blocks: { toolChange: ["T[T] M6 G43 H[T]"] } }, /G43|word H/);
    refuses({ blocks: { spindleOn: ["M4 S[S]"] } }, /M4/);
    refuses({ blocks: { pause: ["M0 F100"] } }, /word F/);
    refuses({ blocks: { spindleOn: ["M3 S[S] P5"] } }, /P word without G4/);
  });

  test("placeholders, ASCII and the ends of a program are checked", () => {
    refuses({ blocks: { spindleOn: ["M3 S[T]"] } }, /\[T\]/);
    refuses({ blocks: { programStart: ["(café)"] } }, /ASCII/);
    refuses({ blocks: { programEnd: ["M0"] } }, /M30 or M2/);
    refuses({ blocks: { spindleStop: ["M9"] } }, /M5/);
    refuses({ blocks: { nope: ["M0"] } }, /no block "nope"/);
    refuses({ decimals: 2 }, /decimals/);
    refuses({ extension: "exe" }, /extension/);
    refuses({ comments: "hash" }, /comments/);
  });

  test("the allowed words pass", () => {
    expect(() =>
      checkDialect({ blocks: { programStart: ["G90 G94 G91.1 G40 G49 G17", "G21 (metric)", "G54"], spindleOn: ["M3 S[S]", "G4 P3"] } }, "post"),
    ).not.toThrow(PostDialectError);
  });
});

describe("the post check breaks on each rule", () => {
  const good = formatProgram(readGrblProgram(JOB, CUSTOM), mach3Like);
  const goodText = good.join("\n");
  /** The good program with one line changed (or removed, when `to` is null). */
  const withLine = (match: RegExp, to: ((l: string) => string) | null, nth = 0): string => {
    let seen = -1;
    return good
      .flatMap((l) => {
        if (!match.test(l) || ++seen !== nth) return [l];
        return to ? [to(l)] : [];
      })
      .join("\n");
  };
  const check = (text: string) => codes(checkPostedProgram(JOB, text, "P"));

  test("the control: the good program has no findings", () => {
    expect(check(goodText)).toEqual([]);
  });
  test("a dropped move", () => {
    expect(check(withLine(/ G1 Z-11/, null))).toContain("post-moves-missing");
  });
  test("an added move", () => {
    expect(check(withLine(/ G1 Z-11/, (l) => `${l}\nG0 Z5`))).toContain("post-moves-added");
  });
  test("two moves swapped", () => {
    const lines = [...good];
    const a = lines.findIndex((l) => / X40 Y90/.test(l));
    expect(a).toBeGreaterThan(0);
    [lines[a], lines[a + 1]] = [lines[a + 1], lines[a]];
    expect(check(lines.join("\n"))).toContain("post-move-differs");
  });
  test("a coordinate rounded", () => {
    expect(check(withLine(/ G2 X85 Y108 I-3/, (l) => l.replace("Y108", "Y108.01")))).toContain("post-move-differs");
  });
  test("an arc centre changed", () => {
    expect(check(withLine(/ G2 X85 Y108 I-3/, (l) => l.replace("I-3", "I3")))).toContain("post-move-differs");
  });
  test("an arc turned the other way", () => {
    expect(check(withLine(/ G2 X85 Y108 I-3/, (l) => l.replace("G2", "G3")))).toContain("post-move-differs");
  });
  test("a feed changed", () => {
    expect(check(withLine(/F120/, (l) => l.replace("F120", "F1200")))).toContain("post-move-differs");
  });
  test("the spindle speed dropped", () => {
    expect(check(withLine(/M3 S18000/, (l) => l.replace("S18000", "S1800")))).toContain("post-move-differs");
  });
  test("the coolant left off", () => {
    expect(check(withLine(/M7/, null))).toContain("post-move-differs");
  });
  test("a missing spindle stop", () => {
    const lines = [...good];
    const last = lines.map((l) => /M5/.test(l)).lastIndexOf(true);
    lines.splice(last, 1);
    expect(check(lines.join("\n"))).toContain("post-no-spindle-stop");
  });
  test("a missing program end", () => {
    expect(check(withLine(/M30/, null))).toContain("post-no-program-end");
  });
  test("a command after the end", () => {
    expect(check(`${goodText}\nM3 S1000`)).toContain("post-after-end");
  });
  test("non-ASCII text", () => {
    expect(check(withLine(/\(2 toolpaths\)/, () => "(2 toolpaths — café)"))).toContain("post-not-ascii");
  });
  test("a word a post may not add", () => {
    expect(check(withLine(/M3 S6000/, (l) => `${l}\nG28`))).toContain("post-unknown-word");
    expect(check(withLine(/M3 S6000/, (l) => `${l}\nG43 H1`))).toContain("post-unknown-word");
    // A word the GRBL program itself carries (the person's G53 retract) is not foreign.
    expect(check(goodText)).not.toContain("post-unknown-word");
  });
});

describe("the pre-flight runs the post check", () => {
  test("lintGCode reports it as an error when the context names the GRBL program", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    applyFile(doc, JSON.parse(readFileSync("examples/mounting-plate-cam.rcam", "utf8")));
    const grbl = postRcamText(readFileSync("examples/mounting-plate-cam.rcam", "utf8"), "t").programs[0].gcode;
    const posted = formatProgram(readGrblProgram(grbl), mach3Like).join("\n");
    const ctx = (bad: string) =>
      lintGCode(bad, buildLintContext(doc, { postReference: { grbl, post: "P" } })).filter((f) => f.code.startsWith("post-"));
    expect(ctx(posted)).toEqual([]);
    const broken = posted.replace(/F900/, "F9000");
    const found = ctx(broken);
    expect(codes(found)).toEqual(["post-move-differs"]);
    expect(found[0].severity).toBe("error");
    // And without the reference it is not run at all.
    expect(lintGCode(broken, buildLintContext(doc)).some((f) => f.code.startsWith("post-"))).toBe(false);
  });
});

describe("the post plugin definition", () => {
  test("posts need api 2, and hooks must be functions with known names", () => {
    const calls = (src: string) => {
      const out: unknown[] = [];
      new Function("definePlugin", src)((d: unknown) => out.push(d));
      return out;
    };
    expect(() => checkDefinition(calls(postFile("", 1)))).toThrow(/needs api: 2/);
    expect(() => checkDefinition(calls(postFile('hooks: { rapid: "G0" }')))).toThrow(/must be a function/);
    expect(() => checkDefinition(calls(postFile("hooks: { onLinear() {} }")))).toThrow(/hook "onLinear"/);
    expect(() => checkDefinition(calls(postFile("colour: 1")))).toThrow(/"colour"/);
    const def = checkDefinition(calls(postFile("comments: 'parentheses', hooks: { feed() {} }")));
    expect(def.manifest.generators).toEqual([]);
    expect(def.manifest.posts?.[0].hooks).toEqual(["feed"]);
    expect(def.manifest.posts?.[0].dialect.comments).toBe("parentheses");
    // The manifest is plain data and checks again as itself (as the app does on arrival).
    expect(checkManifest(structuredClone(def.manifest))).toEqual(def.manifest);
  });

  test("a stored manifest whose dialect was edited to move the machine is refused", () => {
    const def = checkDefinition([{ id: "a.b", name: "A", version: "1", api: 2, posts: [{ id: "p", name: "P", description: "d" }] }]);
    const edited = structuredClone(def.manifest);
    edited.posts![0].dialect.blocks.programStart = ["G0 X0 Y0"];
    expect(() => checkManifest(edited)).toThrow(PluginDefinitionError);
  });
});

describe("installing and running a post", () => {
  test("the example installs, appears as a controller, and writes .tap programs that pass", async () => {
    const m = manager();
    await m.install(MACH3);
    const c = findPluginController(MACH3_ID);
    expect(c?.dialect.extension).toBe("tap");
    expect(millControllers((n) => `${n} (plugin)`).map((x) => x.label)).toContain("Mach3 / UCCNC (plugin)");
    expect(controllerShortName(MACH3_ID)).toBe("Mach3 / UCCNC");
    const r = await m.postProgram(MACH3_ID, JOB, CUSTOM);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.gcode).toContain("G90 G94 G91.1 G40 G49 G17");
    expect(checkPostedProgram(JOB, r.gcode, r.name)).toEqual([]);
    await m.uninstall("rapidcam.mach3-post");
    expect(findPluginController(MACH3_ID)).toBeNull();
    expect((await m.postProgram(MACH3_ID, JOB)).ok).toBe(false);
  });

  test("hooks print their events, and can call the default", async () => {
    const m = manager();
    await m.install(
      postFile(`hooks: {
        rapid(e, out) { return out.default().map((l) => l + " ; rapid"); },
        comment(text, out) { return out.comment(String(text.text).toUpperCase()); },
      }`),
    );
    const r = await m.postProgram("plugin:test.post/p", JOB, CUSTOM);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.gcode).toContain("G0 Z5 ; rapid");
    expect(r.gcode).toContain("; 2 TOOLPATHS");
    expect(checkPostedProgram(JOB, r.gcode, "P")).toEqual([]);
  });

  test("a hook that moves the tool somewhere else is refused at install, with the move named", async () => {
    const m = manager();
    const bad = postFile(`hooks: { feed(e, out) {
      const l = out.default()[0];
      return e.z !== undefined && e.x === undefined ? l.replace(/Z(-?[\\d.]+)/, (_, z) => "Z" + out.num(Number(z) - 1)) : l;
    } }`);
    await expect(m.install(bad)).rejects.toThrow(/post check.*changed the toolpath/);
  });

  test("a hook that drops the spindle stop is refused at install", async () => {
    const m = manager();
    await expect(m.install(postFile("hooks: { spindleStop() { return []; } }"))).rejects.toThrow(/spindle still on|changed the toolpath/);
  });

  test("a hook that throws, returns the wrong thing, or prints too much is refused with its message", async () => {
    const m = manager();
    await expect(m.install(postFile('hooks: { rapid() { throw new Error("boom"); } }'))).rejects.toThrow(/hook rapid failed: boom/);
    await expect(m.install(postFile("hooks: { rapid() { return 42; } }"))).rejects.toThrow(/must return a line/);
    await expect(m.install(postFile('hooks: { rapid() { return Array(60).fill("G0 Z5"); } }'))).rejects.toThrow(/more than 50 lines/);
    await expect(m.install(postFile('hooks: { rapid() { return "G0 Z5 " + "x".repeat(300); } }'))).rejects.toThrow(/longer than 256/);
  });

  test("a hook that never returns is stopped by the time limit", async () => {
    const m = manager(200);
    await expect(m.install(postFile("hooks: { rapid() { for (;;) {} } }"))).rejects.toThrow(/timed out|took longer|Script execution/i);
  }, 20_000);

  test("a hook cannot reach the program's events to change them for later hooks", async () => {
    const m = manager();
    await m.install(
      postFile(`hooks: { rapid(e, out) {
        try { e.z = 999; } catch (err) {}
        return out.default();
      } }`),
    );
    const r = await m.postProgram("plugin:test.post/p", JOB, CUSTOM);
    expect(r.ok && checkPostedProgram(JOB, r.gcode, "P")).toEqual([]);
  });
});

describe("plugin-check", () => {
  test("reports each post, its test job, and a design's findings", async () => {
    const r = await checkPluginSource(MACH3, { rcam: readFileSync("examples/vcarve-sign.rcam", "utf8") });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.generators).toEqual([]);
    expect(r.posts[0].savedId).toBe(MACH3_ID);
    expect(r.posts[0].testJob).toContain("(--- custom start ---)");
    expect(r.posts[0].design?.[0].name).toMatch(/\.tap$/);
    expect(r.posts[0].design?.[0].findings.filter((f) => f.code.startsWith("post-"))).toEqual([]);
  });

  test("a rotary design is refused, not posted as GRBL", async () => {
    const r = await checkPluginSource(MACH3, { rcam: readFileSync("examples/rotary-spiral-dowel.rcam", "utf8") });
    expect(r.ok && r.posts[0].designError).toMatch(/flat mill programs only/);
  });
});

describe("the test jobs", () => {
  test("are what the generator writes today (run scripts/build-post-test-jobs.ts when this fails)", () => {
    expect(readFileSync("src/plugins/postTestJobs.ts", "utf8").replace(/\r\n/g, "\n")).toBe(renderPostTestJobs());
  });
  test("cover a manual tool change, a tool changer, arcs, coolant and custom blocks", () => {
    const [manual, changer] = POST_TEST_JOBS.map((j) => j.gcode);
    expect(manual).toMatch(/\nM0 /);
    expect(changer).toMatch(/\nT2 M6/);
    for (const g of [manual, changer]) {
      expect(g).toMatch(/\nG2 /);
      expect(g).toMatch(/\nM7 /);
      expect(g).toMatch(/\nM8 /);
      expect(g).toContain("; --- custom start ---");
      expect(g).toContain("; --- custom end ---");
    }
  });
});

test("a manual change's pause block can name the tool", () => {
  const d = dialect({ blocks: { pause: ["M0 (change to T[T])"] } });
  const out = formatProgram(readGrblProgram(JOB, CUSTOM), d);
  expect(out).toContain("M0 (change to T2)");
  expect(checkPostedProgram(JOB, out.join("\n"), "P")).toEqual([]);
  // In the code part, a T word sets a tool the GRBL program never selects: caught.
  const tWord = formatProgram(readGrblProgram(JOB, CUSTOM), dialect({ blocks: { pause: ["M0 T[T]"] } }));
  expect(codes(checkPostedProgram(JOB, tWord.join("\n"), "P"))).toContain("post-move-differs");
});
