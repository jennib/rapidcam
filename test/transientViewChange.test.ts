// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { CamHighlighter } from "../src/ui/camBar/camHighlighter";

/**
 * Looking at a toolpath is not editing the file.
 *
 * `toolpathHighlightIds` / `toolpathHighlightColor` / `regionPick*` are view
 * state that happens to be stored on the document — the renderer reads them to
 * shade the geometry an operation touches, and nothing in `.rcam` records them.
 * They were announced through `emitChange`, which is what `ProjectManager`
 * listens to in order to mark the project dirty. So, measured in the running
 * app on the "Mounting Plate + CAM" example:
 *
 *   CLEAN       "Mounting Plate + CAM — RapidCAM"    highlight = null
 *   (click row) "● Mounting Plate + CAM — RapidCAM"  highlight = #f59e42
 *   (click row) "● Mounting Plate + CAM — RapidCAM"  highlight = null
 *
 * The third line is the damage: the highlight is off again, the document is
 * byte-identical to the one that was loaded, and the marker still claims
 * unsaved work — `isDirty` latches, so nothing ever takes it back. The same
 * path fired for opening and CANCELLING a toolpath dialog, and for running a
 * pre-flight check.
 *
 * The `●` is the only thing that says whether Ctrl+S is needed. A false one
 * teaches the reader to ignore the true one.
 */

function fixture() {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  const onDirtyChanged = vi.fn();
  const pm = new ProjectManager(doc, {
    onDocumentChange: () => {},
    onDirtyChanged,
    onSolve: () => {},
    onFitView: () => {},
    onCloseEditors: () => {},
    onDiagnostics: () => {},
  });
  return { doc, pm, onDirtyChanged };
}

describe("transient view state does not dirty the project", () => {
  // Control. Every assertion below is "isDirty stayed false", which a
  // ProjectManager that never marks anything dirty would also satisfy.
  it("still dirties the project for a real edit", () => {
    const { doc, pm, onDirtyChanged } = fixture();
    expect(pm.isDirty).toBe(false);
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    doc.emitChange();
    expect(pm.isDirty).toBe(true);
    expect(onDirtyChanged).toHaveBeenCalled();
  });

  it("does not dirty the project for a view-only change", () => {
    const { doc, pm, onDirtyChanged } = fixture();
    doc.toolpathHighlightColor = "#f59e42";
    doc.emitViewChange();
    expect(pm.isDirty).toBe(false);
    expect(onDirtyChanged).not.toHaveBeenCalled();
  });

  it("still repaints for a view-only change", () => {
    const { doc } = fixture();
    const painted = vi.fn();
    doc.onChange(painted);
    doc.emitViewChange();
    expect(painted).toHaveBeenCalledTimes(1);
    expect(painted).toHaveBeenCalledWith(true);
  });

  /**
   * The behaviour through the class the user actually clicks, not just through
   * the document primitive — the bug was in which emit `CamHighlighter` called,
   * and a test of `emitViewChange` alone would pass with the highlighter still
   * calling `emitChange`.
   */
  it("highlighting a toolpath leaves the project clean", () => {
    const { doc, pm } = fixture();
    const line = new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 });
    doc.add(line);
    doc.emitChange();
    pm.markClean();

    doc.operations.push({
      id: "op1",
      name: "Profile",
      type: "profile",
      entityIds: [line.id],
    } as (typeof doc.operations)[number]);

    const hl = new CamHighlighter(doc);
    hl.highlightOp("op1");
    expect(doc.toolpathHighlightColor).not.toBeNull();
    expect(pm.isDirty, "highlighting an op marked the file unsaved").toBe(false);

    hl.highlightOp(null);
    expect(doc.toolpathHighlightColor).toBeNull();
    expect(pm.isDirty, "the marker stayed after the highlight was cleared").toBe(false);
  });
});
