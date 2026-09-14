// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { ProjectManager } from "../src/io/projectManager";
import { CamHighlighter } from "../src/ui/camBar/camHighlighter";
import type { CAMOperation } from "../src/cam/types";

/**
 * The selected toolpath's cutter path, on the 2-D canvas.
 *
 * Highlighting an operation shaded the geometry it was ASSIGNED and stopped
 * there — which answers "what did I pick" and nothing about where the tool
 * goes. A profile looked identical whether it cut inside the contour, outside
 * it, or on the line; lead-ins, ramps and tabs had no 2-D representation at
 * all. So the highlighter now also posts the op and backplots the real program.
 *
 * What needs guarding is the asynchrony. A post is a worker round-trip, and the
 * user can click a second toolpath — or click the same one again to deselect —
 * while the first is still in flight. Without a generation check the late
 * answer wins, and the canvas then shows one operation's cutter path over
 * another operation's geometry, which is worse than showing no path: both
 * marks are in the operation colour, so it reads as a coherent picture of a
 * toolpath that does not exist.
 */

function docWithOps(...ids: string[]) {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const line = new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 });
  doc.add(line);
  for (const id of ids) {
    doc.operations.push({
      id,
      name: id,
      type: "profile",
      entityIds: [line.id],
    } as CAMOperation);
  }
  return doc;
}

/** A square of cutting moves, as a posted program would express it. */
const SQUARE = "G21\nG90\nG0 X0 Y0\nG1 X10 Y0\nG1 X10 Y10\nG1 X0 Y10\nG1 X0 Y0\n";

describe("2-D toolpath backplot", () => {
  it("backplots the highlighted operation's posted program", async () => {
    const doc = docWithOps("op1");
    const hl = new CamHighlighter(doc, async () => SQUARE);
    hl.highlightOp("op1");
    expect(doc.toolpathBackplot, "cleared synchronously while the post runs").toBeNull();

    await vi.waitFor(() => expect(doc.toolpathBackplot).not.toBeNull());
    const segs = doc.toolpathBackplot!;
    expect(segs.some((s) => !s.rapid)).toBe(true);
    // Four G1 moves around a square, merged into one cutting polyline.
    const cut = segs.filter((s) => !s.rapid);
    expect(cut.reduce((n, s) => n + s.pts.length, 0)).toBeGreaterThanOrEqual(5);
  });

  it("clears the path when the highlight is dropped", async () => {
    const doc = docWithOps("op1");
    const hl = new CamHighlighter(doc, async () => SQUARE);
    hl.highlightOp("op1");
    await vi.waitFor(() => expect(doc.toolpathBackplot).not.toBeNull());
    hl.highlightOp(null);
    expect(doc.toolpathBackplot).toBeNull();
  });

  /**
   * The one that matters. Two posts in flight, answering out of order: the
   * second highlight's path must be what lands, and the first one's late
   * answer must be dropped rather than painted over it.
   */
  it("drops a post that the highlight has already moved past", async () => {
    const doc = docWithOps("op1", "op2");
    const resolvers: ((g: string) => void)[] = [];
    const hl = new CamHighlighter(
      doc,
      () => new Promise<string>((res) => resolvers.push(res)),
    );

    hl.highlightOp("op1");
    hl.highlightOp("op2");
    expect(resolvers.length).toBe(2);

    // op2 answers first, then op1's stale post finally lands.
    resolvers[1]("G21\nG90\nG1 X5 Y5\nG1 X6 Y6\n");
    await vi.waitFor(() => expect(doc.toolpathBackplot).not.toBeNull());
    const afterOp2 = doc.toolpathBackplot;

    resolvers[0](SQUARE);
    await new Promise((r) => setTimeout(r, 0));
    expect(doc.toolpathBackplot, "op1's late post overwrote op2's path").toBe(afterOp2);
  });

  it("drops a late post after the highlight was cleared entirely", async () => {
    const doc = docWithOps("op1");
    let resolve!: (g: string) => void;
    const hl = new CamHighlighter(doc, () => new Promise<string>((r) => (resolve = r)));
    hl.highlightOp("op1");
    hl.highlightOp(null);
    resolve(SQUARE);
    await new Promise((r) => setTimeout(r, 0));
    expect(doc.toolpathBackplot).toBeNull();
  });

  /**
   * A backplot is an extra. A generator that throws — a half-configured op, no
   * Worker in a headless environment — must leave the geometry highlight doing
   * what it always did, not make selecting a toolpath look broken.
   */
  it("survives a post that throws, and keeps the geometry highlight", async () => {
    const doc = docWithOps("op1");
    const hl = new CamHighlighter(doc, async () => {
      throw new Error("no worker here");
    });
    hl.highlightOp("op1");
    await new Promise((r) => setTimeout(r, 0));
    expect(doc.toolpathBackplot).toBeNull();
    expect(doc.toolpathHighlightIds?.size).toBe(1);
    expect(doc.toolpathHighlightColor).not.toBeNull();
  });

  it("works with no post source at all", () => {
    const doc = docWithOps("op1");
    const hl = new CamHighlighter(doc);
    hl.highlightOp("op1");
    expect(doc.toolpathHighlightColor).not.toBeNull();
    expect(doc.toolpathBackplot).toBeNull();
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
    const hl = new CamHighlighter(doc, async () => SQUARE);
    hl.highlightOp("op1");
    await vi.waitFor(() => expect(doc.toolpathBackplot).not.toBeNull());
    expect(pm.isDirty).toBe(false);
    expect(onDirtyChanged).not.toHaveBeenCalled();
  });
});
