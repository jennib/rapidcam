// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { OpBackplotResult } from "../src/cam/gcodeWorkerClient";
import { parseGcodePath } from "../src/cam/gcodePath";
import type { CAMOperation } from "../src/cam/types";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";
import { LineEntity, RasterImageEntity } from "../src/model/entities";
import { COLORS } from "../src/view/colors";
import { CamBackplotManager } from "../src/ui/camBar/camBackplotManager";
import { CamHighlighter } from "../src/ui/camBar/camHighlighter";
import { mountCamBar } from "./support/camBar";

/**
 * Every operation's cutter path, on the 2-D canvas.
 *
 * Highlighting an operation shaded the geometry it was ASSIGNED and stopped
 * there — which answers "what did I pick" and nothing about where the tool
 * goes. A profile looked identical whether it cut inside the contour, outside
 * it, or on the line; lead-ins, ramps and tabs had no 2-D representation at
 * all. So the panel posts the ops and backplots the real programs.
 *
 * The first version drew ONE path — the selected op's — and summoned it on the
 * click. That failed twice over. It was unfindable ("I don't know where to look
 * for toolpath visualization if you did that"), and one path at a time cannot
 * answer the question a 2-D view is for: do these two operations overlap.
 * Vectric and Fusion both draw the job's paths together and emphasise the one
 * you are working on, and that is what this does now. Selecting a row changes
 * which path is emphasised, never whether a path exists.
 *
 * What needs guarding is the asynchrony. A post is a worker round-trip and the
 * user keeps editing while it runs, so a path can arrive for an operation that
 * has already changed. The guard is the cache key, captured before the request
 * goes out — see `opProgramKey.ts`.
 */

/** A square of cutting moves, as a posted program would express it. */
const SQUARE = "G21\nG90\nG0 X0 Y0\nG1 X10 Y0\nG1 X10 Y10\nG1 X0 Y10\nG1 X0 Y0\n";

function docWithOps(...ids: string[]): CADDocument {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const line = new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }, "L1");
  doc.add(line);
  for (const id of ids) {
    doc.operations.push({
      id,
      name: id,
      type: "profile",
      entityIds: [line.id],
      // A real value, because two of the tests below edit it and back again to
      // ask what the cache did. Starting from `undefined` never returns to the
      // same key — the field is absent from the first fingerprint and present
      // in the third — which made the round trip look like a re-post whether
      // the cache had been pruned or not.
      depth: -3,
    } as CAMOperation);
  }
  return doc;
}

/**
 * The extra fields the CARD builder reads — tool, feeds, safe Z.
 * `docWithOps` builds the minimum the manager reads, which is less; anything
 * that mounts the real panel needs these or the card throws formatting them.
 */
function withCardFields(op: CAMOperation): CAMOperation {
  return {
    ...op,
    toolNumber: 1,
    toolType: "end-mill",
    diameter: 6,
    stepdown: 1,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 12000,
    safeZ: 5,
  } as CAMOperation;
}

/** A backplot source that answers every op with the same program. */
function posts(gcode: string): {
  fn: (d: CADDocument, ops: CAMOperation[]) => Promise<OpBackplotResult[]>;
  calls: string[][];
} {
  const calls: string[][] = [];
  return {
    calls,
    fn: async (_d, ops) => {
      calls.push(ops.map((o) => o.id));
      return ops.map((op) => ({ id: op.id, segments: parseGcodePath(gcode).segments }));
    },
  };
}

describe("2-D toolpath backplot", () => {
  it("draws every operation's path, not just a selected one", async () => {
    const doc = docWithOps("op1", "op2");
    const src = posts(SQUARE);
    new CamBackplotManager(doc, () => ({}), src.fn).refresh();

    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(2));
    expect(doc.toolpathBackplots.map((l) => l.opId)).toEqual(["op1", "op2"]);
    for (const layer of doc.toolpathBackplots) {
      expect(
        layer.segments.some((s) => !s.rapid),
        `${layer.opId} has no cutting moves`,
      ).toBe(true);
    }
    // One worker round-trip for the batch, not one per op.
    expect(src.calls).toEqual([["op1", "op2"]]);
  });

  it("posts an inlay twice so both boards reach the canvas", async () => {
    const doc = docWithOps();
    doc.operations.push({
      id: "inl",
      name: "inlay",
      type: "inlay",
      entityIds: ["L1"],
      side: "outside",
    } as CAMOperation);
    const src = posts(SQUARE);
    new CamBackplotManager(doc, () => ({}), src.fn).refresh();

    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(2));
    const layers = doc.toolpathBackplots;
    expect(layers.map((l) => l.opId)).toEqual(["inl", "inl"]);
    expect(layers.some((l) => l.variant === "male")).toBe(true);
    // The pocket and the plug are separate posts, not one program.
    expect(src.calls).toEqual([["inl"], ["inl"]]);
  });

  it("marks a relief op so the canvas draws it over the image", async () => {
    const doc = docWithOps();
    doc.operations.push({
      id: "rr",
      name: "rough",
      type: "relief-rough",
      entityIds: ["L1"],
      side: "outside",
    } as CAMOperation);
    new CamBackplotManager(doc, () => ({}), posts(SQUARE).fn).refresh();

    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));
    expect(doc.toolpathBackplots[0].relief).toBe(true);
  });

  it("draws the flip registration pins so their bore is visible", async () => {
    const doc = docWithOps();
    doc.flip = {
      axis: "h",
      registration: "pins",
      pinDiameter: 6,
      pinDepth: 4,
      pins: [
        { x: 100, y: 20 },
        { x: 100, y: 180 },
      ],
    };
    new CamBackplotManager(doc, () => ({}), posts(SQUARE).fn).refresh();

    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));
    const pin = doc.toolpathBackplots[0];
    expect(pin.drill).toBe(true);
    expect(pin.diameter).toBe(6);
    expect(pin.color).toBe(COLORS.fixture);
    expect(pin.segments.filter((s) => s.plunge)).toHaveLength(2);
  });

  it("hides a hidden op's path without re-posting when unhidden", async () => {
    const doc = docWithOps("op1", "op2");
    const src = posts(SQUARE);
    const mgr = new CamBackplotManager(doc, () => ({}), src.fn);
    mgr.refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(2));

    doc.hiddenBackplotOpIds.add("op1");
    mgr.refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));
    expect(doc.toolpathBackplots[0].opId).toBe("op2");

    doc.hiddenBackplotOpIds.delete("op1");
    mgr.refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(2));
    expect(src.calls.length, "un-hiding must not re-post").toBe(1);
  });

  it("carries every op's tool diameter so the swath ribbon can draw", async () => {
    const doc = docWithOps("op1");
    doc.operations[0] = { ...doc.operations[0], diameter: 6 } as CAMOperation;
    new CamBackplotManager(doc, () => ({}), posts(SQUARE).fn).refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));
    expect(doc.toolpathBackplots[0].diameter).toBe(6);
  });

  it("gives each operation the colour its row and swatch carry", async () => {
    const doc = docWithOps("op1", "op2");
    const src = posts(SQUARE);
    new CamBackplotManager(doc, () => ({}), src.fn).refresh();

    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(2));
    const [a, b] = doc.toolpathBackplots;
    expect(a.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(a.color, "two operations must not share a colour").not.toBe(b.color);

    // The same palette entry the highlighted row is painted with — the swatch,
    // the row and the path are meant to read as one thing.
    new CamHighlighter(doc).highlightOp("op2");
    expect(doc.toolpathHighlightColor).toBe(b.color);
  });

  /**
   * The bug this branch introduced and this test exists to keep out.
   *
   * A posted program is written about the WORK origin, so its coordinates are
   * the drawing's minus (ox, oy). Zero the job on the centre of a 200mm blank
   * and every point of the program is 100mm from the geometry it cuts. Drawn
   * unshifted, the path is a confident picture of a cut in the wrong place.
   */
  it("puts the path where the cut is, on a job that is not zeroed at the corner", async () => {
    const centred = docWithOps("op1");
    centred.origin = { x: "center", y: "center", z: "top" };
    // Program coordinates for a cut that runs from the middle of the blank to
    // 10mm right of it — i.e. canvas (100,100) → (110,100).
    const src = posts("G21\nG90\nG1 X0 Y0\nG1 X10 Y0\n");
    new CamBackplotManager(centred, () => ({}), src.fn).refresh();

    await vi.waitFor(() => expect(centred.toolpathBackplots.length).toBe(1));
    const pts = centred.toolpathBackplots[0].segments.flatMap((s) => s.pts);
    expect(pts[0]).toEqual({ x: 100, y: 100 });
    expect(pts[pts.length - 1]).toEqual({ x: 110, y: 100 });
  });

  /**
   * A rotary job's backplot posts the FLAT (unrolled) program — not the wrapped
   * one — so its XY walk is already in surface millimetres on the unrolled
   * canvas: the path the tool actually takes. It is drawn like any other op.
   */
  it("draws a rotary job's unrolled path", async () => {
    const doc = docWithOps("op1");
    doc.machineKind = "mill-rotary";
    const src = posts(SQUARE);
    new CamBackplotManager(doc, () => ({}), src.fn).refresh();

    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));
    expect(src.calls).toEqual([["op1"]]);
  });

  it("drops an operation's path when the operation is deleted", async () => {
    const doc = docWithOps("op1", "op2");
    const src = posts(SQUARE);
    const mgr = new CamBackplotManager(doc, () => ({}), src.fn);
    mgr.refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(2));

    doc.operations = doc.operations.filter((o) => o.id !== "op1");
    mgr.refresh();
    expect(doc.toolpathBackplots.map((l) => l.opId)).toEqual(["op2"]);
  });

  /**
   * The one that matters for asynchrony. An op edited while its post is in
   * flight must not be painted with the path measured for what it used to be:
   * the answer is filed under the key captured at request time, which no longer
   * matches, so the op simply stays pending and gets re-posted.
   */
  it("does not paint an operation with a path measured before it was edited", async () => {
    const doc = docWithOps("op1");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: number[] = [];
    const mgr = new CamBackplotManager(
      doc,
      () => ({}),
      async (_d, ops) => {
        seen.push(ops.length);
        await gate;
        return ops.map((op) => ({ id: op.id, segments: parseGcodePath(SQUARE).segments }));
      },
    );
    mgr.refresh();
    await vi.waitFor(() => expect(seen.length).toBe(1));

    // The op changes while the worker is busy — a different depth is a
    // different program.
    doc.operations[0] = { ...doc.operations[0], depth: -9 } as CAMOperation;
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(doc.toolpathBackplots, "painted a stale path").toEqual([]);

    // ...and the edited op is still pending, so the next refresh re-posts it.
    mgr.refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));
  });

  /**
   * A backplot is an extra. A generator that throws — a half-configured op, no
   * Worker in a headless environment — must leave everything else drawing.
   */
  it("keeps the other operations' paths when one op's generator throws", async () => {
    const doc = docWithOps("op1", "op2");
    new CamBackplotManager(
      doc,
      () => ({}),
      async (_d, ops) =>
        ops.map((op) => ({
          id: op.id,
          segments: op.id === "op1" ? null : parseGcodePath(SQUARE).segments,
        })),
    ).refresh();

    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));
    expect(doc.toolpathBackplots[0].opId).toBe("op2");
  });

  it("survives a post source that rejects", async () => {
    const doc = docWithOps("op1");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    new CamBackplotManager(
      doc,
      () => ({}),
      async () => {
        throw new Error("no worker here");
      },
    ).refresh();

    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(doc.toolpathBackplots).toEqual([]);
    warn.mockRestore();
  });

  /**
   * `CamBar` re-renders its list on every document change — including the
   * transient one this publishes — and every render calls `refresh`. An emit
   * that does not check whether anything actually changed is therefore not a
   * wasted repaint but an infinite loop.
   */
  it("announces nothing when a refresh changes nothing", async () => {
    const doc = docWithOps("op1");
    const src = posts(SQUARE);
    const mgr = new CamBackplotManager(doc, () => ({}), src.fn);
    mgr.refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));

    const seen = vi.fn();
    doc.onChange(seen);
    mgr.refresh();
    mgr.refresh();
    expect(seen).not.toHaveBeenCalled();
    expect(src.calls.length, "re-posted a path it already had").toBe(1);
  });

  it("does not re-announce when a flip job's pin layer is unchanged", async () => {
    const doc = docWithOps();
    doc.flip = {
      axis: "h",
      registration: "pins",
      pinDiameter: 6,
      pinDepth: 4,
      pins: [
        { x: 100, y: 20 },
        { x: 100, y: 180 },
      ],
    };
    const mgr = new CamBackplotManager(doc, () => ({}), posts(SQUARE).fn);
    mgr.refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));

    const seen = vi.fn();
    doc.onChange(seen);
    mgr.refresh();
    mgr.refresh();
    expect(
      seen,
      "the memoized pin layer must not re-emit on a no-op refresh",
    ).not.toHaveBeenCalled();
  });

  /**
   * The cache is keyed by what the program depends on, so an hour of editing
   * would otherwise accumulate every intermediate path — and one measured
   * pocket is 180k points. Entries for keys the document no longer has are
   * dropped, which is only observable as a re-post when an edit is undone.
   */
  it("forgets the path for a version of the op that no longer exists", async () => {
    const doc = docWithOps("op1");
    const src = posts(SQUARE);
    const mgr = new CamBackplotManager(doc, () => ({}), src.fn);
    mgr.refresh();
    await vi.waitFor(() => expect(src.calls.length).toBe(1));

    doc.operations[0] = { ...doc.operations[0], depth: -9 } as CAMOperation;
    mgr.refresh();
    await vi.waitFor(() => expect(src.calls.length).toBe(2));

    doc.operations[0] = { ...doc.operations[0], depth: -3 } as CAMOperation;
    mgr.refresh();
    await vi.waitFor(() => expect(src.calls.length).toBe(3));
  });

  /** Like the highlight itself, a backplot is view state — never unsaved work. */
  it("does not dirty the project", async () => {
    const doc = docWithOps("op1");
    const onDirtyChanged = vi.fn();
    const pm = new ProjectManager(doc, {
      onDocumentChange: () => {},
      onDirtyChanged,
      onSolve: () => {},
      onFitView: () => {},
      onCloseEditors: () => {},
      onDiagnostics: () => {},
    });
    pm.markClean();
    // `markClean` itself announces a dirty-state change; the question here is
    // whether anything AFTER it does.
    onDirtyChanged.mockClear();
    new CamBackplotManager(doc, () => ({}), posts(SQUARE).fn).refresh();

    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(1));
    expect(pm.isDirty).toBe(false);
    expect(onDirtyChanged).not.toHaveBeenCalled();
  });
});

describe("which path is emphasised", () => {
  it("follows the highlighted row, and clears with it", () => {
    const doc = docWithOps("op1", "op2");
    const hl = new CamHighlighter(doc);

    hl.highlightOp("op2");
    expect(doc.toolpathBackplotFocusId).toBe("op2");
    hl.highlightOp(null);
    expect(doc.toolpathBackplotFocusId).toBeNull();
  });

  /**
   * Deselecting used to erase the picture, because the path only existed while
   * a row was selected. Now every path is drawn and the selection only decides
   * which one is in front — so letting go of a row must leave the others alone.
   */
  it("leaves every path on the drawing when the selection is dropped", async () => {
    const doc = docWithOps("op1", "op2");
    new CamBackplotManager(doc, () => ({}), posts(SQUARE).fn).refresh();
    await vi.waitFor(() => expect(doc.toolpathBackplots.length).toBe(2));

    const hl = new CamHighlighter(doc);
    hl.highlightOp("op1");
    hl.highlightOp(null);
    expect(doc.toolpathBackplots.length).toBe(2);
  });
});

describe("the panel keeps the canvas honest", () => {
  /**
   * Found by driving the app: delete the last toolpath and its cutter path
   * stayed on the drawing, for a document that no longer had an operation to
   * explain it.
   *
   * `CamBar.renderOps` returned early on an empty list — sensibly, since there
   * were no rows to build — and the backplot refresh sat after that return.
   * The empty list is exactly the case the canvas most needs telling about, so
   * the two background jobs now run outside the part that can return early.
   */
  /**
   * A disposed panel does no further work.
   *
   * The panel schedules two debounced timers the moment it renders. A timer
   * outlives whatever scheduled it, so one that fires after the panel is gone
   * reaches for a document and a `window` that may not be there — and in a test
   * run, for a `console.warn` whose RPC channel is closing. CI failed on exactly
   * that: every test passed, one unhandled rejection, exit 1.
   */
  it("stops its background work when the panel is disposed", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const doc = docWithOps("op1");
      doc.operations[0] = withCardFields(doc.operations[0]);
      const host = document.createElement("div");
      document.body.appendChild(host);
      const bar = mountCamBar(host, doc);

      bar.dispose();
      await vi.advanceTimersByTimeAsync(3000);

      // Undisposed, the backplot post fires here, finds no Worker, and warns.
      expect(warn, "a disposed panel was still posting").not.toHaveBeenCalled();
      host.remove();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("takes the last toolpath's path off the drawing when the toolpath is deleted", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = docWithOps("op1");
    doc.operations[0] = withCardFields(doc.operations[0]);
    const host = document.createElement("div");
    document.body.appendChild(host);
    // Disposed below: the panel schedules a debounced post the moment it
    // renders, and a timer that fires after the test has ended reaches for an
    // environment vitest has already torn down.
    const bar = mountCamBar(host, doc);

    // Stand in for a landed post: a path is on the canvas for the one op.
    doc.toolpathBackplots = [
      { opId: "op1", color: "#4aa3ff", segments: parseGcodePath(SQUARE).segments },
    ];

    doc.operations = [];
    doc.emitChange();

    expect(doc.toolpathBackplots, "a path for an operation that no longer exists").toEqual([]);
    bar.dispose();
    host.remove();
    warn.mockRestore();
  });

  it("hides both passes when the relief group header eye is clicked", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    const img = doc.add(new RasterImageEntity("img1", { x: 0, y: 0 }, 50, 50, 0));
    const rough = withCardFields({
      id: "rough",
      name: "Roughing",
      type: "relief-rough",
      entityIds: [img.id],
      toolNumber: 1,
      diameter: 6,
    } as CAMOperation);
    const finish = withCardFields({
      id: "finish",
      name: "Finishing",
      type: "engrave",
      entityIds: [img.id],
      toolNumber: 2,
      diameter: 3,
    } as CAMOperation);
    doc.operations = [rough, finish];

    const host = document.createElement("div");
    document.body.appendChild(host);
    const bar = mountCamBar(host, doc);

    const groupCard = host.querySelector(".tp-op-group") as HTMLElement;
    expect(groupCard, "relief group card rendered").not.toBeNull();
    const groupEye = groupCard.querySelector(
      ".tp-op-top .tp-op-actions .tp-icon-btn[title*='both passes' i][title*='paths']",
    ) as HTMLButtonElement;
    expect(groupEye, "group eye button exists").not.toBeNull();

    // Click to hide both passes
    groupEye.click();
    expect(doc.hiddenBackplotOpIds.has("rough")).toBe(true);
    expect(doc.hiddenBackplotOpIds.has("finish")).toBe(true);

    // Click again to unhide both passes
    groupEye.click();
    expect(doc.hiddenBackplotOpIds.has("rough")).toBe(false);
    expect(doc.hiddenBackplotOpIds.has("finish")).toBe(false);

    bar.dispose();
    host.remove();
    warn.mockRestore();
  });
});
