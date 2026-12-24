// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { adoptBoards, newBoard } from "../src/cam/boards";
import { defaultFlipSettings } from "../src/cam/flip";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import { setHasToolChanger, setPostFor } from "../src/core/prefs";
import { setLocaleSetting } from "../src/i18n";
import { CADDocument, type DocMetadata } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

/**
 * Spindle speed, feeds and laser settings, in the export window and on the printed page.
 * Every number is held against the S and F words of the program the window was given,
 * because that is what the machine will run.
 */

const seen = vi.hoisted(() => ({ programs: [] as string[] }));
vi.mock("../src/ui/busy", () => ({ busyOn() {}, busyOff() {}, nextPaint: async () => {} }));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/ui/toast", () => ({ toast() {} }));
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  const flip = await import("../src/cam/flip");
  const klein = await import("../src/cam/klein");
  const keep = (...programs: string[]) => seen.programs.push(...programs);
  return {
    generateGCodeInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) => {
      const program = gcode.generateGCode(ops, doc, opts);
      keep(program);
      return program;
    },
    generateFlipProgramsInWorker: async (doc: CADDocument, opts: object) => {
      const out = flip.generateFlipPrograms(doc, opts);
      keep(out.sideA, out.sideB);
      return out;
    },
    generateInlayProgramsInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) => {
      const out = gcode.generateInlayPrograms(ops, doc, opts);
      keep(out.female, out.male);
      return out;
    },
    generateRotaryProgramInWorker: async (doc: CADDocument, opts: object) => {
      const out = klein.generateRotaryProgram(doc, opts);
      keep(out.program);
      return out;
    },
  };
});

const op = (name: string, id: string, over: Partial<CAMOperation> = {}): CAMOperation =>
  ({
    ...DEFAULTS,
    id: name,
    name,
    type: "pocket",
    side: "inside",
    diameter: 6,
    stepdown: 3,
    depth: -3,
    safeZ: 5,
    spindleSpeed: 18000,
    feedrate: 1000,
    plungeRate: 300,
    entityIds: [id],
    ...over,
  }) as CAMOperation;

const board = (width = 300, height = 200) => {
  const doc = new CADDocument({ width, height });
  doc.stockThickness = 18;
  return doc;
};
const square = (doc: CADDocument, x: number, y: number) =>
  doc.add(new RectEntity({ x, y }, { x: x + 40, y: y + 40 })).id;

async function open(doc: CADDocument, name = "Tray") {
  const { CamExportService } = await import("../src/ui/camBar/camExportService");
  const service = new CamExportService({ doc, getProjectName: () => name });
  void service.generate();
  await vi.waitFor(() => expect(document.querySelector(".export-pane")).not.toBeNull());
}

/** One program's lines, as the window shows them. */
const said = (pane = 0): string[] =>
  [...document.querySelectorAll(".export-pane")[pane].querySelectorAll(".export-setup p")].map(
    (p) => p.textContent!,
  );
const find = (text: string, pane = 0) => said(pane).filter((l) => l.includes(text));

/** The printed pages, a list of lines each. */
function pages(): { heading: string; sub: string; lines: string[] }[] {
  document.querySelector<HTMLButtonElement>(".export-setup-print")!.click();
  const html = document.querySelector<HTMLIFrameElement>(".setup-sheet-frame")!.srcdoc;
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll("section")].map((s) => ({
    heading: s.querySelector("h1")!.textContent!,
    sub: s.querySelector(".sub")!.textContent!,
    lines: [...s.querySelectorAll("td p")].map((p) => p.textContent!),
  }));
}

/** The values of one letter's words in a stretch of a program, comments left out. */
function words(program: string, letter: string): number[] {
  const code = program.replace(/;.*/g, "");
  const all = [...code.matchAll(new RegExp(`${letter}(\\d+(?:\\.\\d+)?)`, "g"))].map((m) => Number(m[1]));
  return [...new Set(all)].sort((a, b) => a - b);
}
/** The part of a program one toolpath takes up. */
const block = (program: string, name: string) =>
  program.split("; --- ").find((b) => b.includes(`"${name}"`))!;
/** Every feed a line gives. */
const feeds = (line: string) =>
  [...line.matchAll(/(\d+(?:–\d+)?) mm\/min/g)]
    .flatMap((m) => m[1].split("–").map(Number))
    .sort((a, b) => a - b);

beforeEach(() => {
  localStorage.clear();
  recordDisclaimerAccepted();
  setPostFor("mill", "grbl");
  setPostFor("laser", "grbl-dynamic");
  setHasToolChanger(true);
  seen.programs.length = 0;
  vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockReturnValue(null);
});
afterEach(() => {
  setLocaleSetting("en");
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("a router's bits", () => {
  test("each says its spindle speed and its feeds, and they are the program's own", async () => {
    const doc = board();
    doc.operations = [
      op("Rough", square(doc, 20, 40)),
      op("Fine", square(doc, 120, 40), {
        toolNumber: 2,
        diameter: 3,
        spindleSpeed: 22000,
        feedrate: 640,
        plungeRate: 180,
      }),
    ];
    await open(doc);
    expect(find("rpm")).toEqual([
      "18000 rpm, cutting at 1000 mm/min, plunging at 300 mm/min",
      "22000 rpm, cutting at 640 mm/min, plunging at 180 mm/min",
    ]);
    const [program] = seen.programs;
    expect(words(program, "S")).toEqual([18000, 22000]);
    expect(words(block(program, "Rough"), "F")).toEqual(feeds(find("rpm")[0]));
    expect(words(block(program, "Fine"), "F")).toEqual(feeds(find("rpm")[1]));
    // The paper says what the window says.
    expect(pages()[0].lines).toEqual(expect.arrayContaining(find("rpm")));
  });

  test("two toolpaths with one bit but not one feed: each is named with its own", async () => {
    const doc = board();
    doc.operations = [
      op("Slow", square(doc, 20, 40), { feedrate: 700 }),
      op("Quick", square(doc, 120, 40), { feedrate: 1500 }),
      op("Also slow", square(doc, 200, 40), { feedrate: 700 }),
    ];
    await open(doc);
    expect(find("End Mill")).toHaveLength(1);
    expect(find("rpm")).toEqual([
      "Slow, Also slow: 18000 rpm, cutting at 700 mm/min, plunging at 300 mm/min",
      "Quick: 18000 rpm, cutting at 1500 mm/min, plunging at 300 mm/min",
    ]);
    const [program] = seen.programs;
    for (const [i, name] of ["Slow", "Quick"].entries()) {
      expect(feeds(find("rpm")[i]), name).toEqual(words(block(program, name), "F"));
    }
  });

  test("a new spindle speed without a new bit is not lost", async () => {
    const doc = board();
    doc.operations = [
      op("First", square(doc, 20, 40)),
      op("Second", square(doc, 120, 40), { spindleSpeed: 12000 }),
    ];
    for (const post of ["grbl", "smoothie", "linuxcnc"]) {
      document.body.replaceChildren();
      setPostFor("mill", post);
      await open(doc);
      expect(find("rpm").map((l) => l.split(",")[0]), post).toEqual([
        "First: 18000 rpm",
        "Second: 12000 rpm",
      ]);
    }
  });

  test("a bore that winds in slower than it cuts gives both feeds", async () => {
    const doc = board();
    const hole = doc.add(new CircleEntity({ x: 60, y: 60 }, 5)).id;
    doc.operations = [
      op("Bore", hole, {
        type: "profile",
        depth: -12,
        stepdown: 6,
        plungeRate: 100,
        rampAngle: 20,
      }),
    ];
    await open(doc);
    const used = words(block(seen.programs[0], "Bore"), "F");
    expect(used.length, "the control: a third feed is really there").toBe(3);
    const [plunge, ramp, cut] = used;
    expect(find("rpm")).toEqual([
      `18000 rpm, cutting at ${Math.round(ramp)}–${cut} mm/min, plunging at ${plunge} mm/min`,
    ]);
  });

  test("no spindle speed in the program: it says so, and stands out", async () => {
    const doc = board();
    doc.operations = [op("Dial", square(doc, 20, 40), { spindleSpeed: 0 })];
    await open(doc);
    expect(words(seen.programs[0], "S")).toEqual([0]);
    expect(find("rpm")).toEqual([]);
    expect(find("mm/min")).toEqual(["cutting at 1000 mm/min, plunging at 300 mm/min"]);
    const line = [...document.querySelectorAll(".export-setup p")].find((p) =>
      p.textContent!.startsWith("The program sets no spindle speed."),
    )!;
    expect([...line.classList]).toEqual(["export-setup-warn", "export-setup-sub"]);
  });

  test("a drag knife has feeds and no spindle to speak of", async () => {
    const doc = board();
    doc.operations = [op("Vinyl", square(doc, 20, 40), { type: "drag-knife", depth: -0.3 })];
    await open(doc);
    expect(find("Drag knife")).toHaveLength(1);
    expect(find("mm/min")).toEqual(["cutting at 1000 mm/min, plunging at 300 mm/min"]);
    expect(find("spindle speed")).toEqual([]);
  });

  test("in inches a minute when the drawing is in inches", async () => {
    const doc = board();
    doc.displayUnit = "in";
    doc.operations = [op("Rough", square(doc, 20, 40), { feedrate: 1524, plungeRate: 520.7 })];
    await open(doc);
    expect(find("rpm")).toEqual(["18000 rpm, cutting at 60 in/min, plunging at 20.5 in/min"]);
  });

  test("round a cylinder F is a time for each move, so it is not passed off as a feed", async () => {
    const doc = board(120, 100);
    doc.machineKind = "mill-rotary";
    doc.rotary = { diameter: 40, wrapAxis: "y", axisWord: "A" } as CADDocument["rotary"];
    doc.operations = [op("Rings", square(doc, 20, 20))];
    await open(doc);
    expect(seen.programs[0]).toContain("G93");
    expect(find("rpm")).toEqual([
      "18000 rpm, the program sets the feed for each move as the cylinder turns",
    ]);
  });
});

describe("a job of several programs: each page has its own", () => {
  test("two boards", async () => {
    const doc = board(400, 300);
    doc.stockRect = { x: 0, y: 0, width: 400, height: 300 };
    const thin = newBoard(doc, 6);
    adoptBoards(doc, [thin]);
    doc.operations = [
      op("Thick", square(doc, 50, 50)),
      op("Thin", square(doc, thin.x + 50, thin.y + 50), { feedrate: 1450 }),
    ];
    await open(doc);
    expect([find("rpm", 0), find("rpm", 1)]).toEqual([
      ["18000 rpm, cutting at 1000 mm/min, plunging at 300 mm/min"],
      ["18000 rpm, cutting at 1450 mm/min, plunging at 300 mm/min"],
    ]);
    const printed = pages();
    expect(printed[1].lines).toEqual(expect.arrayContaining(find("rpm", 1)));
    expect(printed[1].lines).not.toEqual(expect.arrayContaining(find("rpm", 0)));
  });

  test("two sides, with the pin holes' own feed", async () => {
    const doc = board();
    doc.operations = [
      op("Top", square(doc, 20, 40)),
      op("Under", square(doc, 200, 40), { face: "bottom", feedrate: 820 }),
    ];
    doc.flip = defaultFlipSettings(doc);
    await open(doc);
    expect(feeds(find("rpm", 1).join())).toEqual(words(seen.programs[1], "F"));
    expect([...new Set(feeds(find("rpm", 0).join()))]).toEqual(words(seen.programs[0], "F"));
    expect(find("rpm", 1)[0]).toContain("cutting at 820 mm/min");
  });

  test("both boards of an inlay", async () => {
    const doc = board(200, 200);
    doc.operations = [op("Star", square(doc, 80, 80), { type: "inlay", toolType: "v-bit", vAngle: 60 })];
    await open(doc);
    for (const pane of [0, 1]) {
      expect([...new Set(feeds(find("rpm", pane).join()))]).toEqual(words(seen.programs[pane], "F"));
    }
  });
});

describe("a laser", () => {
  const beam = (name: string, id: string, over: Partial<CAMOperation> = {}) =>
    op(name, id, {
      type: "profile",
      side: "outside",
      feedrate: 300,
      laserPower: 80,
      laserPasses: 2,
      kerfWidth: 0.15,
      ...over,
    });
  const sheet = () => {
    const doc = board();
    doc.machineKind = "laser";
    doc.stockThickness = 3.2;
    return doc;
  };

  test("board thickness, and power, speed, passes and kerf for each toolpath", async () => {
    const doc = sheet();
    doc.operations = [
      beam("Rings", square(doc, 20, 40), { type: "engrave", laserPower: 25, feedrate: 2400, laserPasses: 1 }),
      beam("Outline", square(doc, 100, 40)),
      beam("Lid", square(doc, 200, 40)),
      beam("On the line", square(doc, 200, 120), { side: "on" }),
    ];
    await open(doc);
    expect(said()).toContain("300 × 200 × 3.2 mm");
    expect(find("power")).toEqual([
      "Rings: 25% power (S250), 2400 mm/min, 1 pass",
      "Outline, Lid: 80% power (S800), 300 mm/min, 2 passes, kerf 0.15 mm",
      // Nothing is moved over for the kerf there.
      "On the line: 80% power (S800), 300 mm/min, 2 passes",
    ]);
    expect(pages()[0].lines).toEqual(expect.arrayContaining(find("power")));
  });

  test.each([
    ["grbl-dynamic", "S800"],
    ["grbl-constant", "S800"],
    ["linuxcnc-laser", "S800"],
    ["marlin", "S204"],
    ["smoothie", "S0.8"],
  ])("%s: the percentage typed, and the %s that is in the program", async (post, s) => {
    setPostFor("laser", post);
    const doc = sheet();
    doc.operations = [beam("Outline", square(doc, 100, 40))];
    await open(doc);
    expect(find("power")).toEqual([
      `Outline: 80% power (${s}), 300 mm/min, 2 passes, kerf 0.15 mm`,
    ]);
    const program = block(seen.programs[0], "Outline");
    expect(words(program, "S").map((v) => `S${v}`)).toEqual([s]);
    expect(words(program, "F")).toEqual([300]);
  });

  test("a layer's settings win over the toolpath's, as they do in the program", async () => {
    const doc = sheet();
    const id = square(doc, 100, 40);
    const layer = doc.layers.find((l) => l.id === doc.entities.find((e) => e.id === id)!.layerId)!;
    layer.laser = { feedrate: 450, laserPower: 65, laserPasses: 3, kerfWidth: 0.2 } as typeof layer.laser;
    doc.operations = [beam("Outline", id)];
    await open(doc);
    expect(find("power")).toEqual(["Outline: 65% power (S650), 450 mm/min, 3 passes, kerf 0.2 mm"]);
    expect(words(block(seen.programs[0], "Outline"), "S")).toEqual([650]);
  });

  test("round a cylinder: the speed over the surface, which is what F stays for a laser", async () => {
    const doc = board(120, Math.PI * 40);
    doc.machineKind = "laser-rotary";
    doc.rotary = { diameter: 40, wrapAxis: "y", axisWord: "A" } as CADDocument["rotary"];
    doc.operations = [beam("Rings", square(doc, 20, 20), { kerfWidth: 0 })];
    await open(doc);
    expect(seen.programs[0]).not.toContain("G93");
    expect(words(block(seen.programs[0], "Rings"), "F")).toEqual([300]);
    expect(find("power")).toEqual(["Rings: 80% power (S800), 300 mm/min, 2 passes"]);
  });

  test("a toolpath that never fires has no line, and the others keep their own kerf", async () => {
    const doc = sheet();
    doc.operations = [
      beam("Nothing", "gone", { kerfWidth: 0.9 }),
      beam("Outline", square(doc, 100, 40)),
    ];
    await open(doc);
    expect(find("power")).toEqual(["Outline: 80% power (S800), 300 mm/min, 2 passes, kerf 0.15 mm"]);
  });
});

describe("the page's heading", () => {
  const heading = async (name: string, metadata?: DocMetadata) => {
    const doc = board();
    if (metadata) doc.metadata = metadata;
    doc.operations = [op("Rough", square(doc, 20, 40))];
    await open(doc, name);
    return pages()[0];
  };

  test("the project's name", async () => {
    const page = await heading("Tray");
    expect(page.heading).toBe("Tray");
    expect(page.sub).toMatch(/^Setup sheet · /);
  });

  test("a drawing without one goes by the job name in its settings", async () => {
    expect((await heading("Untitled", { job: "Kitchen drawer" })).heading).toBe("Kitchen drawer");
  });

  test("without either it is never called untitled, and the program is still named", async () => {
    const page = await heading("Untitled");
    expect(page.heading).toBe("Setup sheet");
    expect(page.sub).not.toContain("Setup sheet");
    expect(page.lines.some((l) => /^untitled_all_.*\.nc$/.test(l))).toBe(true);
  });
});

test.each(["de", "es", "fr", "ja", "zh-CN"] as const)("in %s the numbers are the same and nothing is left in English", async (locale) => {
  setLocaleSetting(locale);
  const doc = board();
  doc.operations = [op("A", square(doc, 20, 40)), op("B", square(doc, 120, 40), { spindleSpeed: 0, feedrate: 750 })];
  await open(doc);
  const lines = said().join("\n");
  for (const number of ["18000", "1000 mm/min", "750 mm/min", "300 mm/min"]) expect(lines).toContain(number);
  expect(lines).not.toMatch(/setupSheet\.|cutting|plunging|program sets/);
});
