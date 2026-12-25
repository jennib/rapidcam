// @vitest-environment happy-dom
/**
 * The Thread toolpath as a job sees it: what is posted, what pre-flight says, where the
 * toolpath goes in the list, and what the dialog offers and saves. The shape of the
 * thread itself is test/threadMilling.test.ts.
 *
 * A mistake in here breaks a cutter rather than a part, so most of it is about refusing.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, insertIndexForNewOp, lintDocumentFast, lintGCode } from "../src/cam/lint";
import { STARTER_THREAD_MILL, threadHoles, threadHoleSize, threadName } from "../src/cam/threadOp";
import { THREAD_SIZES } from "../src/cam/thread";
import { type CAMOperation, cutterKey, DEFAULTS, type ToolDef } from "../src/cam/types";
import { StorageKeys } from "../src/core/storageKeys";
import { readThreadSwitch, threadsOn } from "../src/core/threadSwitch";
import { en } from "../src/i18n/locales/en";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

const op = (over: Partial<CAMOperation>): CAMOperation => ({
  id: "t",
  name: "Thread 1",
  type: "thread",
  side: "outside",
  entityIds: ["H"],
  toolType: "thread-mill",
  toolNumber: 3,
  diameter: 4,
  tipFlat: 0,
  neckDiameter: 2.2,
  reach: 12,
  feedrate: 250,
  plungeRate: 250,
  spindleSpeed: 12000,
  safeZ: 5,
  depth: -8,
  stepdown: 1,
  stepover: 0.4,
  threadDiameter: 6,
  threadPitch: 1,
  threadPasses: 3,
  ...over,
});
const hole = (over: Partial<CAMOperation> = {}): CAMOperation =>
  op({
    id: "h",
    name: "Hole",
    type: "profile",
    side: "inside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 3,
    plungeRate: 100,
    depth: -10,
    tipFlat: undefined,
    neckDiameter: undefined,
    reach: undefined,
    ...over,
  });

function job(ops: CAMOperation[], holeAcross = 5): CADDocument {
  const doc = new CADDocument({ width: 100, height: 80 }, "mm");
  doc.stockThickness = 12;
  doc.add(new CircleEntity({ x: 40, y: 30 }, holeAcross / 2, "H"));
  doc.operations = ops;
  return doc;
}
const codes = (doc: CADDocument): string[] =>
  lintDocumentFast(buildLintContext(doc))
    .filter((f) => f.code.startsWith("thread"))
    .map((f) => `${f.code} ${f.severity}`);
/** What a good job says, and nothing else. */
const UNTRIED = "thread-untried warning";

const post = (doc: CADDocument): string => generateGCode(doc.operations, doc);

describe("what is posted", () => {
  it("cuts the thread, slower at the middle than the tooth, and never below the hole", () => {
    const g = post(job([hole(), op({})]));
    const part = g.slice(g.indexOf("; Thread:"));
    expect(part).toContain("6 x 1mm right-hand");
    expect(part.match(/^G3 .*Z/gm)?.length).toBeGreaterThan(20);
    const deepest = Math.min(...[...part.matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1])));
    expect(deepest).toBeLessThan(-8);
    expect(deepest).toBeGreaterThan(-10);
    const feeds = [...part.matchAll(/^G3 .*F([\d.]+)/gm)].map((m) => Number(m[1]));
    expect(feeds.length).toBeGreaterThan(0);
    for (const f of feeds) expect(f).toBeLessThan(250);
  });

  it("names the cutter as a thread mill in the header", () => {
    expect(post(job([hole(), op({})]))).toMatch(/T3 .*Thread ?Mill/);
  });

  it.each([
    ["an end mill", { toolType: "end-mill" as const }, /needs a thread mill/],
    ["no neck given", { neckDiameter: undefined }, /size missing/],
    ["no reach given", { reach: undefined }, /size missing/],
    ["a thread deeper than the reach", { depth: -14 }, /deeper than the cutter reaches/],
  ])("cuts nothing with %s, and says why", (_what, over, why) => {
    const g = post(job([op(over)]));
    expect(g).toMatch(why);
    expect(g).not.toMatch(/^G[123] .*Z-/m);
  });

  it("cuts nothing on a cylinder", () => {
    const doc = job([op({})]);
    doc.machineKind = "mill-rotary";
    doc.rotary = { axisWord: "A", diameter: 60, wrapAxis: "y" };
    expect(doc.isRotary).toBe(true);
    expect(post(doc)).toMatch(/needs flat stock/);
    expect(codes(doc)).toEqual(["thread-on-rotary error", UNTRIED]);
  });

  it("uses the job's copy of the tool, neck and reach included", () => {
    const doc = job([hole(), op({ toolId: "tm", neckDiameter: undefined, reach: undefined })]);
    doc.tools.push({ ...STARTER_THREAD_MILL, id: "tm" });
    expect(threadHoles(doc, doc.operations[1])[0].plan).not.toHaveProperty("problem");
  });
});

describe("pre-flight", () => {
  it("control: a good job is told only that this is new", () => {
    expect(codes(job([hole(), op({})]))).toEqual([UNTRIED]);
  });

  it("a job without a thread is told nothing", () => {
    expect(codes(job([hole()]))).toEqual([]);
  });

  it.each<[string, CAMOperation[], number, string]>([
    ["no toolpath makes the hole", [op({})], 5, "thread-no-hole warning"],
    ["the hole comes after", [op({}), hole()], 5, "thread-no-hole warning"],
    ["the hole is as deep as the thread, no more", [hole({ depth: -8 }), op({})], 5, "thread-hole-short error"],
    ["the hole is too small for the screw", [hole(), op({})], 4.6, "thread-hole-small warning"],
    ["two turns", [hole(), op({ depth: -2 })], 5, "thread-few-turns warning"],
    ["the cutter is wider than the hole", [hole(), op({ diameter: 6, neckDiameter: 4 })], 5, "thread-cutter-too-wide error"],
    ["the hole is as wide as the screw", [hole(), op({})], 6, "thread-hole-too-wide error"],
    ["the tooth is blunt", [hole(), op({ tipFlat: 0.6 })], 5, "thread-tip-too-wide error"],
    ["the neck is nearly as wide as the tooth", [hole(), op({ neckDiameter: 3.4 })], 5, "thread-neck-rubs error"],
    ["it is deeper than the reach", [hole({ depth: -12 }), op({ reach: 6 })], 5, "thread-too-deep error"],
    ["the neck is missing", [hole(), op({ neckDiameter: undefined })], 5, "thread-bad-size error"],
    ["the tool is an end mill", [hole(), op({ toolType: "end-mill" })], 5, "thread-needs-thread-mill error"],
    ["another toolpath uses the thread mill", [hole({ toolType: "thread-mill" }), op({})], 5, "thread-mill-other-toolpath error"],
  ])("%s", (_what, ops, across, code) => {
    expect(codes(job(ops, across)).sort()).toEqual([code, UNTRIED].sort());
  });

  it("asks for the real numbers while the example thread mill is still in", () => {
    const doc = job([hole(), op({ toolId: STARTER_THREAD_MILL.id })]);
    doc.tools.push({ ...STARTER_THREAD_MILL });
    expect(codes(doc)).toEqual(["thread-starter-tool warning", UNTRIED]);
    doc.tools[0].neckDiameter = 2.1;
    expect(codes(doc)).toEqual([UNTRIED]);
    // Somebody's own thread mill that happens to be the same size is theirs.
    const own = job([hole(), op({ toolId: "mine" })]);
    own.tools.push({ ...STARTER_THREAD_MILL, id: "mine" });
    expect(codes(own)).toEqual([UNTRIED]);
  });

  it("a drill's point does not count as depth", () => {
    const drill = (depth: number) => hole({ type: "drill", side: "outside", toolType: "drill", diameter: 5, tipAngle: 118, depth });
    // The tool goes 8.6 down; a 5 mm drill's point is 1.5 long.
    expect(codes(job([drill(-9), op({})]))).toContain("thread-hole-short error");
    expect(codes(job([drill(-10.5), op({})]))).toEqual([UNTRIED]);
  });

  it("a thread does not excuse a drill of the wrong size", () => {
    const drill = hole({ type: "drill", side: "outside", toolType: "drill", diameter: 3, depth: -12 });
    const said = (ops: CAMOperation[]) =>
      lintDocumentFast(buildLintContext(job(ops))).filter((f) => f.code === "drill-size-mismatch").length;
    expect(said([drill, op({})])).toBe(1);
    // Control: a profile on the same circle does.
    expect(said([drill, hole({ id: "p" })])).toBe(0);
  });
});

it("going down the empty hole is not called a fast plunge, and into wood it still is", () => {
  const fast = (doc: CADDocument) =>
    lintGCode(post(doc), buildLintContext(doc)).some((f) => f.code === "fast-plunge");
  expect(fast(job([hole(), op({})]))).toBe(false);
  expect(fast(job([hole({ type: "pocket", rampAngle: 90, plungeRate: 5000, feedrate: 250 }), op({})]))).toBe(true);
});

describe("its place in the list", () => {
  it("a hole added after the thread goes before it", () => {
    const doc = job([hole({ id: "x", entityIds: [] }), op({})]);
    expect(insertIndexForNewOp(doc, hole())).toBe(1);
    // Control: an engraving on the same circle does not make a hole.
    expect(insertIndexForNewOp(doc, hole({ type: "engrave", depth: -0.2 }))).toBe(2);
  });
});

describe("the sizes and the cutter", () => {
  it("the example thread mill cuts the sizes a new toolpath starts on, and is refused where it would rub", () => {
    for (const s of THREAD_SIZES) {
      const t = op({ ...STARTER_THREAD_MILL, id: "t", name: "T", threadDiameter: s.diameter, threadPitch: s.pitch });
      const h = threadHoles(job([t], s.hole), t)[0];
      const cuts = ["M5", "M6", "M8", "1/4-20", "5/16-18"].includes(s.id);
      expect("problem" in h.plan, s.id).toBe(!cuts);
      expect(threadHoleSize(s.diameter, s.pitch)).toBe(s.hole);
      expect(threadName(t, "mm")).toBe(s.label);
    }
  });

  it("two thread mills as wide as each other but with other necks are two cutters", () => {
    expect(cutterKey(op({}))).not.toBe(cutterKey(op({ neckDiameter: 2 })));
    // Control: a neck on any other cutter is not a difference.
    const mill = { toolType: "end-mill" as const };
    expect(cutterKey(op(mill))).toBe(cutterKey(op({ ...mill, neckDiameter: 2 })));
  });
});

// ---- the dialog ---------------------------------------------------------------

function openDialog(doc: CADDocument, edit = false): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  const button = edit
    ? host.querySelector<HTMLButtonElement>('.tp-icon-btn[title="Edit"]')
    : [...host.querySelectorAll<HTMLButtonElement>("button.cam-add-btn")].find((b) =>
        b.textContent?.includes("Add Toolpath"),
      );
  if (!button) throw new Error("no button to open the dialog");
  button.click();
  const dialog = document.querySelector<HTMLElement>(".tp-dialog");
  if (!dialog) throw new Error("dialog did not open");
  return dialog;
}
const at = <T extends HTMLElement>(root: HTMLElement, id: string): T => {
  const el = root.querySelector<T>(`[data-testid="${id}"]`);
  if (!el) throw new Error(`no ${id}`);
  return el;
};
function choose(dialog: HTMLElement, id: string, value: string): void {
  const sel = at<HTMLSelectElement>(dialog, id);
  sel.value = value;
  if (sel.value !== value) throw new Error(`${id} does not offer ${value}`);
  sel.dispatchEvent(new Event("change"));
}
const offers = (dialog: HTMLElement, id: string): string[] =>
  [...at<HTMLSelectElement>(dialog, id).options].map((o) => o.value);
const shown = (el: Element | null | undefined): boolean => {
  for (let e = el as HTMLElement | null; e; e = e.parentElement) if (e.style.display === "none") return false;
  return !!el;
};
const field = (dialog: HTMLElement, label: string): HTMLInputElement => {
  const f = [...dialog.querySelectorAll<HTMLElement>(".tp-field")].filter((x) =>
    x.querySelector("label")?.textContent?.startsWith(label),
  );
  const i = (f.find((x) => x.style.display !== "none") ?? f[0])?.querySelector("input");
  if (!i) throw new Error(`no field ${label}`);
  return i;
};
const type = (dialog: HTMLElement, label: string, v: string): void => {
  const i = field(dialog, label);
  i.value = v;
  i.dispatchEvent(new Event("change"));
};
const apply = (dialog: HTMLElement): void => dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")?.click();

function picked(across: number, ops: CAMOperation[] = []): CADDocument {
  const doc = job(ops, across);
  for (const e of doc.entities) if (e.id === "H") e.selected = true;
  return doc;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

describe("the switch", () => {
  it("is off until the address turns it on, and stays as it was otherwise", () => {
    readThreadSwitch("");
    expect(threadsOn()).toBe(false);
    readThreadSwitch("?threads=on");
    readThreadSwitch("");
    expect(threadsOn()).toBe(true);
    readThreadSwitch("?threads=off");
    expect(threadsOn()).toBe(false);
  });

  it("off, neither the toolpath nor the thread mill is offered", () => {
    const dialog = openDialog(picked(5));
    expect(offers(dialog, "op-type-select")).not.toContain("thread");
    expect(offers(dialog, "tool-type-select")).not.toContain("thread-mill");
  });

  it("off, a job that came with a thread still opens it for editing, unchanged", () => {
    const doc = picked(5, [op({ threadHand: "left" })]);
    const before = { ...doc.operations[0] };
    const dialog = openDialog(doc, true);
    expect(at<HTMLSelectElement>(dialog, "op-type-select").value).toBe("thread");
    expect(at<HTMLSelectElement>(dialog, "tool-type-select").value).toBe("thread-mill");
    apply(dialog);
    for (const [k, v] of Object.entries(before)) expect(doc.operations[0][k as keyof CAMOperation], k).toEqual(v);
  });
});

describe("the Thread toolpath in the dialog", () => {
  beforeEach(() => localStorage.setItem(StorageKeys.threads, "1"));

  it("starts on the thread whose hole is the circle picked", () => {
    const doc = picked(6.8);
    const dialog = openDialog(doc);
    choose(dialog, "op-type-select", "thread");
    expect(at<HTMLSelectElement>(dialog, "thread-size").value).toBe("M8");
    expect(at(dialog, "thread-hole-note").textContent).toBe("Make the hole 6.80 mm wide first.");
    apply(dialog);
    expect(doc.operations[0]).toMatchObject({
      type: "thread",
      name: "Thread 1",
      entityIds: ["H"],
      toolType: "thread-mill",
      threadDiameter: 8,
      threadPitch: 1.25,
      threadPasses: DEFAULTS.threadPasses,
    });
    expect(doc.operations[0].depth).toBeLessThan(0);
    for (const k of ["threadHand", "threadLarger", "threadSpringPass", "startDepth"] as const)
      expect(doc.operations[0][k], k).toBeUndefined();
  });

  it("another size changes the hole it asks for, and says the circle does not match", () => {
    const doc = picked(5);
    const dialog = openDialog(doc);
    choose(dialog, "op-type-select", "thread");
    choose(dialog, "thread-size", "1/4-20");
    expect(at(dialog, "thread-hole-note").textContent).toBe(
      "Make the hole 5.11 mm wide first. The circle you picked is 5.00 mm.",
    );
    type(dialog, "Pitch", "1.1");
    expect(at<HTMLSelectElement>(dialog, "thread-size").value).toBe("own");
    apply(dialog);
    expect(doc.operations[0].threadDiameter).toBeCloseTo(6.35, 6);
    expect(doc.operations[0].threadPitch).toBeCloseTo(1.1, 6);
  });

  it("everything typed is saved", () => {
    const doc = picked(5);
    const dialog = openDialog(doc);
    choose(dialog, "op-type-select", "thread");
    choose(dialog, "thread-hand", "left");
    type(dialog, "Thread depth", "6");
    type(dialog, "Cut larger by", "0.05");
    type(dialog, "Passes", "5");
    at<HTMLInputElement>(dialog, "thread-spring").click();
    type(dialog, "Neck", "2");
    type(dialog, "Reach", "9");
    type(dialog, "Tip Flat", "0.04");
    apply(dialog);
    expect(doc.operations[0]).toMatchObject({
      threadHand: "left",
      depth: -6,
      threadLarger: 0.05,
      threadPasses: 5,
      threadSpringPass: false,
      neckDiameter: 2,
      reach: 9,
      tipFlat: 0.04,
    });
  });

  it("a hole added after its thread goes before it, and the message says that reason", () => {
    const doc = picked(5, [op({})]);
    const dialog = openDialog(doc);
    choose(dialog, "op-type-select", "profile-inside");
    apply(dialog);
    expect(doc.operations.map((o) => o.type)).toEqual(["profile", "thread"]);
    expect(document.querySelector(".toast")?.textContent).toMatch(/hole has to be there/);
  });

  it("shows its own rows in place of Cut's, and the tool's", () => {
    const dialog = openDialog(picked(5));
    choose(dialog, "op-type-select", "thread");
    expect(shown(at(dialog, "thread-size"))).toBe(true);
    expect(shown(field(dialog, "Stepdown"))).toBe(false);
    expect(shown(dialog.querySelector(".tp-tool-summary"))).toBe(true);
    // Control: on a profile it is the other way round.
    choose(dialog, "op-type-select", "profile-inside");
    expect(shown(at(dialog, "thread-size"))).toBe(false);
    expect(shown(field(dialog, "Stepdown"))).toBe(true);
  });

  it("brings a thread mill with its own number, and takes it away again", () => {
    const doc = picked(5);
    const dialog = openDialog(doc);
    const tool = () => [at<HTMLSelectElement>(dialog, "tool-type-select").value, field(dialog, "Diameter").value];
    choose(dialog, "op-type-select", "pocket");
    const mine = tool();
    choose(dialog, "op-type-select", "thread");
    expect(tool()[0]).toBe("thread-mill");
    for (const other of ["pocket", "chamfer", "thread", "engrave", "thread", "drill"]) {
      choose(dialog, "op-type-select", other);
      expect(tool()[0] === "thread-mill", other).toBe(other === "thread");
    }
    expect(tool()).toEqual(mine);
  });

  it("the library's own thread mill is used before the starter", () => {
    const own: ToolDef = { ...STARTER_THREAD_MILL, id: "own", name: "Mine", number: 7, diameter: 4.5, neckDiameter: 3.1 };
    localStorage.setItem(StorageKeys.toolLibrary, JSON.stringify([own]));
    const doc = picked(6.8);
    const dialog = openDialog(doc);
    choose(dialog, "op-type-select", "thread");
    apply(dialog);
    expect(doc.operations[0]).toMatchObject({ toolId: "own", toolNumber: 7, diameter: 4.5, neckDiameter: 3.1, reach: 14 });
  });

  it("a saved thread turned into a pocket does not keep the thread mill, nor its neck", () => {
    const doc = picked(5, [op({})]);
    const dialog = openDialog(doc, true);
    choose(dialog, "op-type-select", "pocket");
    apply(dialog);
    expect(doc.operations[0]).toMatchObject({ type: "pocket", toolType: "end-mill" });
    for (const k of ["neckDiameter", "reach", "tipFlat", "threadDiameter", "threadPitch"] as const)
      expect(doc.operations[0][k], k).toBeUndefined();
  });

  it("a saved thread turned into a pocket and back keeps its own thread mill", () => {
    const doc = picked(5, [op({ diameter: 3.3, neckDiameter: 2.1, reach: 11 })]);
    const dialog = openDialog(doc, true);
    choose(dialog, "op-type-select", "pocket");
    choose(dialog, "op-type-select", "thread");
    apply(dialog);
    expect(doc.operations[0]).toMatchObject({ diameter: 3.3, neckDiameter: 2.1, reach: 11, toolNumber: 3 });
  });
});

it("every thread finding has its own words in the dictionary", () => {
  const said = Object.keys(en.lintFindings).filter((k) => k.startsWith("thread-"));
  expect(said).toHaveLength(15);
});
