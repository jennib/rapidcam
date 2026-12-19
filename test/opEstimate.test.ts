// @vitest-environment happy-dom
import { RELIEF_CARD_PROGRAM_BUDGET_MM, reliefRasterLengthMM } from "../src/cam/reliefEstimate";
import { expect, test, vi } from "vitest";
import { type GCodeOptions, estimateOpSeconds } from "../src/cam/gcode";
import type { OpEstimateResult } from "../src/cam/gcodeWorkerClient";
import { formatDuration } from "../src/cam/timeEstimate";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { RasterImageEntity, RectEntity } from "../src/model/entities";
import { OpEstimateManager } from "../src/ui/camBar/opEstimateManager";
import { mountCamBar } from "./support/camBar";

/**
 * Per-op run-time estimates: a clock-and-ellipsis placeholder, then a 150ms-debounced
 * worker round-trip (which posts each op's G-code) fills the times in.
 *
 * Most of what is guarded here is the CACHE KEY, because the failure mode is
 * not a missing time — it is a WRONG one that nothing corrects. A card whose
 * key missed an input looks settled forever after, and it is read before
 * cutting. Every test below that ends in "invalidates" is one such input.
 */

function millDoc(): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 60 }));
  const op: CAMOperation = {
    id: "op0",
    name: "profile 0",
    type: "profile",
    side: "outside",
    entityIds: [rect.id],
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

test("the op list renders a placeholder before the debounced estimate lands", () => {
  const doc = millDoc();
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);

  // The clock is a drawn <svg> beside the text, not a `⏱` inside it — see
  // `setEstimateLabel`. Assert both halves: the text alone would still pass if
  // the icon silently stopped being emitted.
  const slots = [...host.querySelectorAll<HTMLElement>(".tp-op-time")];
  expect(slots.map((e) => e.textContent)).toEqual(["…"]);
  expect(slots.map((e) => !!e.querySelector("svg"))).toEqual([true]);
});

test("scheduleOpEstimates fills missing times from the worker", async () => {
  vi.useFakeTimers();
  const doc = millDoc();
  const results: OpEstimateResult[] = [{ id: "op0", seconds: 42 }];
  const mgr = new OpEstimateManager(
    doc,
    () => ({}),
    async () => results,
  );
  const el = document.createElement("div");
  el.textContent = "…";
  mgr.registerElement("op0", el);

  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);

  expect(mgr.getCached(doc.operations[0])).toBe(42);
  expect(el.textContent).toContain("42");
  vi.useRealTimers();
});

test("scheduleOpEstimates skips ops that already have a cached time", async () => {
  vi.useFakeTimers();
  const doc = millDoc();
  let calls = 0;
  const mgr = new OpEstimateManager(
    doc,
    () => ({}),
    async () => {
      calls++;
      return [];
    },
  );
  const el = document.createElement("div");
  mgr.registerElement("op0", el);
  mgr.setCachedById("op0", 7);

  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);

  expect(calls).toBe(0);
  vi.useRealTimers();
});

test("setCachedById records and renders a generated toolpath's time", () => {
  const doc = millDoc();
  const mgr = new OpEstimateManager(doc, () => ({}));
  const el = document.createElement("div");
  mgr.registerElement("op0", el);

  mgr.setCachedById("op0", 42);

  expect(mgr.getCached(doc.operations[0])).toBe(42);
  expect(el.textContent).not.toBe("…");
  expect(el.textContent).toContain("42");
});

test("setCachedById ignores an unknown op id", () => {
  const doc = millDoc();
  const mgr = new OpEstimateManager(doc, () => ({}));
  mgr.setCachedById("nope", 42);
  expect(mgr.getCached(doc.operations[0])).toBeUndefined();
});

// --- cache key: every input a posted program's length depends on -------------

test("editing the bound TOOL's feedrate invalidates the estimate", async () => {
  vi.useFakeTimers();
  const doc = millDoc();
  doc.tools = [
    {
      id: "t1",
      name: "6mm flat",
      toolType: "end-mill",
      diameter: 6,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
    },
  ];
  doc.operations[0].toolId = "t1";

  // The real estimator, so the numbers are the generator's and not a fixture's.
  const mgr = new OpEstimateManager(
    doc,
    () => ({}),
    async (d, ops) => ops.map((o) => ({ id: o.id, seconds: estimateOpSeconds(o, d, {}) })),
  );
  const el = document.createElement("div");
  mgr.registerElement("op0", el);
  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);
  const fast = mgr.getCached(doc.operations[0]);
  expect(fast).toBeGreaterThan(0);

  // Quarter the tool's feedrate in the library. The op's own JSON never moves —
  // feeds come from doc.tools once toolId is set — so a key built from the op
  // alone reported the old time forever (measured: 85.8s shown as 333.5s ran).
  doc.tools[0].feedrate = 250;
  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);

  const slow = mgr.getCached(doc.operations[0]);
  expect(slow).toBeGreaterThan((fast as number) * 3);
  expect(el.textContent).toBe(`~${formatDuration(slow as number)}`);
  expect(el.querySelector("svg"), "the clock icon went missing").toBeTruthy();
  vi.useRealTimers();
});

test("resizing the geometry an op cuts invalidates the estimate", async () => {
  vi.useFakeTimers();
  const doc = millDoc();
  const mgr = new OpEstimateManager(
    doc,
    () => ({}),
    async (d, ops) => ops.map((o) => ({ id: o.id, seconds: estimateOpSeconds(o, d, {}) })),
  );
  mgr.registerElement("op0", document.createElement("div"));
  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);
  const small = mgr.getCached(doc.operations[0]);
  expect(small).toBeGreaterThan(0);

  // The op holds entityIds, not points: a bigger rectangle is a longer cut with
  // a byte-identical op.
  const rect = doc.entities.find((e) => e instanceof RectEntity) as RectEntity;
  rect.p1 = { x: 1000, y: 600 };
  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);

  expect(mgr.getCached(doc.operations[0])).toBeGreaterThan((small as number) * 3);
  vi.useRealTimers();
});

// --- the round trip ---------------------------------------------------------

test("an op edited mid-flight is not backdated to the in-flight answer", async () => {
  vi.useFakeTimers();
  const doc = millDoc();
  let calls = 0;
  let resolveFn!: (r: OpEstimateResult[]) => void;
  const mgr = new OpEstimateManager(
    doc,
    () => ({}),
    () => {
      calls++;
      return new Promise<OpEstimateResult[]>((res) => {
        resolveFn = res;
      });
    },
  );
  const el = document.createElement("div");
  el.textContent = "…";
  mgr.registerElement("op0", el);

  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200); // in flight, measured at feedrate 1000

  doc.operations[0].feedrate = 100; // the user drops the feed 10x meanwhile
  resolveFn([{ id: "op0", seconds: 42 }]); // the worker answers for the OLD op
  await vi.advanceTimersByTimeAsync(0);

  // 42s belonged to the op as it was. The edited op must not inherit it, and
  // its card must not show it.
  expect(mgr.getCached(doc.operations[0])).toBeUndefined();
  expect(el.textContent).toBe("…");

  // And it must not be stuck: the next schedule asks again.
  const before = calls;
  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);
  expect(calls).toBe(before + 1);
  vi.useRealTimers();
});

test("only one estimate batch is in flight at a time", async () => {
  vi.useFakeTimers();
  const doc = millDoc();
  let calls = 0;
  const resolvers: ((r: OpEstimateResult[]) => void)[] = [];
  const mgr = new OpEstimateManager(
    doc,
    () => ({}),
    () => {
      calls++;
      return new Promise<OpEstimateResult[]>((res) => resolvers.push(res));
    },
  );
  mgr.registerElement("op0", document.createElement("div"));

  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);
  doc.operations[0].depth = -6;
  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);

  // The worker runs its queue serially, so a duplicate batch also sits in front
  // of the user's next export.
  expect(calls).toBe(1);

  // The change that arrived mid-flight is not dropped — it runs after.
  resolvers[0]([{ id: "op0", seconds: 5 }]);
  await vi.advanceTimersByTimeAsync(200);
  expect(calls).toBe(2);
  vi.useRealTimers();
});

test("a burst of changes coalesces into one round-trip", async () => {
  vi.useFakeTimers();
  const doc = millDoc();
  let calls = 0;
  const mgr = new OpEstimateManager(
    doc,
    () => ({}),
    async () => {
      calls++;
      return [];
    },
  );
  mgr.registerElement("op0", document.createElement("div"));
  for (let i = 0; i < 10; i++) {
    mgr.scheduleOpEstimates();
    await vi.advanceTimersByTimeAsync(20);
  }
  await vi.advanceTimersByTimeAsync(300);
  expect(calls).toBe(1);
  vi.useRealTimers();
});

test("a failed op keeps its placeholder instead of claiming ~0 s", async () => {
  vi.useFakeTimers();
  const doc = millDoc();
  const mgr = new OpEstimateManager(
    doc,
    () => ({}),
    async () => [{ id: "op0", seconds: null }],
  );
  const el = document.createElement("div");
  el.textContent = "…";
  mgr.registerElement("op0", el);

  mgr.scheduleOpEstimates();
  await vi.advanceTimersByTimeAsync(200);

  // The worker reports null, not 0, when a generator throws — "⏱ ~0 s" is a
  // confident claim that the op is free.
  expect(el.textContent).toBe("…");
  expect(mgr.getCached(doc.operations[0])).toBeUndefined();
  vi.useRealTimers();
});

// --- the machine's speeds ----------------------------------------------------

test("changing the machine's speeds invalidates the estimate", () => {
  // The program has not changed — only how fast the machine is said to run it.
  // A key that left that out would keep painting the old time on every card after
  // Machine Settings was saved: present, plausible, and wrong.
  const doc = millDoc();
  let motion: GCodeOptions["motion"] = null;
  const mgr = new OpEstimateManager(doc, () => ({ motion }));
  const op = doc.operations[0];

  mgr.setCachedById("op0", 42);
  expect(mgr.getCached(op)).toBe(42);

  motion = { accel: 200 };
  expect(mgr.getCached(op), "an acceleration appeared").toBeUndefined();

  mgr.setCachedById("op0", 99);
  expect(mgr.getCached(op)).toBe(99);

  motion = { accel: 400 };
  expect(mgr.getCached(op), "a different acceleration is a different answer").toBeUndefined();

  // Going back finds the time that was measured under those speeds — not a miss,
  // and not the 42 from before they were set.
  motion = { accel: 200 };
  expect(mgr.getCached(op)).toBe(99);
  motion = null;
  expect(mgr.getCached(op)).toBe(42);
});

test("the card's tooltip names the model its number came from", () => {
  const doc = millDoc();
  let motion: GCodeOptions["motion"] = null;
  const mgr = new OpEstimateManager(doc, () => ({ motion }));
  const op = doc.operations[0];
  expect(mgr.estimateTipKey(op)).toBe("opItem.estimateTip");
  motion = { rapidZ: 1500 };
  expect(mgr.estimateTipKey(op)).toBe("opItem.estimateTipMotion");
});

test("a past-budget relief card never claims the machine's speeds — it says what it IS instead", () => {
  // A relief too big to post on every edit is timed as raster length ÷ feed
  // (reliefCardFormulaSeconds), which does not know about acceleration. Saying it "uses the speeds in Machine Settings" would
  // quote a model the number did not come from, and saying it is the generic full-speed
  // estimate would hide that it never read the image. It gets its own tooltip.
  registerEmbeddedImage({
    id: "img-tip",
    name: "img-tip",
    width: 4,
    height: 4,
    data: btoa(String.fromCharCode(...new Array(16).fill(0))),
  });
  const doc = new CADDocument({ width: 800, height: 800 });
  doc.stockThickness = 10;
  const img = doc.add(new RasterImageEntity("img-tip", { x: 10, y: 10 }, 600, 600, 0));
  const relief: CAMOperation = {
    id: "rel",
    name: "relief",
    type: "engrave",
    entityIds: [img.id],
    side: "outside",
    toolType: "ball-nose",
    toolNumber: 1,
    diameter: 2,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 3,
    stepover: 0.4,
    rasterLineInterval: 0.5,
    rasterDotPitch: 0.5,
  };
  doc.operations.push(relief);
  expect(reliefRasterLengthMM(relief, doc)).toBeGreaterThan(RELIEF_CARD_PROGRAM_BUDGET_MM);
  const mgr = new OpEstimateManager(doc, () => ({ motion: { accel: 200 } }));
  expect(mgr.estimateTipKey(relief)).toBe("opItem.estimateTipRelief");
  // A relief within the budget IS timed with those speeds (#400), and says so.
  img.widthMM = 20;
  img.heightMM = 20;
  expect(mgr.estimateTipKey(relief)).toBe("opItem.estimateTipMotion");
  img.widthMM = 600;
  img.heightMM = 600;
  // ...and with no speeds saved it is still the relief wording, not the generic one.
  expect(new OpEstimateManager(doc, () => ({})).estimateTipKey(relief)).toBe(
    "opItem.estimateTipRelief",
  );
  // Positive control: the same speeds DO reach an ordinary toolpath.
  const mill = millDoc();
  expect(
    new OpEstimateManager(mill, () => ({ motion: { accel: 200 } })).estimateTipKey(
      mill.operations[0],
    ),
  ).toBe("opItem.estimateTipMotion");
});
