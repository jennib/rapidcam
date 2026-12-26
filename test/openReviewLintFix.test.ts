// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { loadLibrary } from "../src/cam/toolLibrary";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { checkRcamText } from "../src/io/aiCheck";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { lintFixActions } from "../src/ui/lintFixApply";
import { closeAllModals } from "../src/ui/modal";

/**
 * The drill-size fix in the third box that lists findings: the one that reviews a
 * file just opened ("<name> opened with 1 issue").
 *
 * Pre-flight already offered "Cut N holes to size with Profile (inside)" at export
 * (#555). Opening a file whose Drill has an end mill smaller than its holes put the
 * same warning in this box as text only, so the button turned up one step later
 * than the warning did. The check behind this box reduced each finding to a line of
 * text, which is where the fix was lost: the issue now carries it.
 */

/** A 5 mm and a 3 mm hole on one Drill with a 3 mm end mill (or `toolType`). */
function drillFile(toolType: "end-mill" | "drill" = "end-mill") {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 12;
  const big = doc.add(new CircleEntity({ x: 40, y: 60 }, 2.5));
  const small = doc.add(new CircleEntity({ x: 90, y: 60 }, 1.5));
  doc.operations.push({
    ...DEFAULTS,
    id: "drill-1",
    name: "Screw holes",
    type: "drill",
    side: "outside",
    entityIds: [big.id, small.id],
    depth: -6,
    diameter: 3,
    toolType,
  } as CAMOperation);
  return { file: serializeDoc(doc, "holes"), big: big.id, small: small.id };
}

const managers: ProjectManager[] = [];

function manager(): { pm: ProjectManager; doc: CADDocument } {
  const doc = new CADDocument({ width: 200, height: 150 });
  const pm = new ProjectManager(doc, {
    onDocumentChange: () => {},
    onDirtyChanged: () => {},
    onSolve: () => {},
    onFitView: () => {},
    onCloseEditors: () => {},
    onDiagnostics: () => {},
  });
  managers.push(pm);
  return { pm, doc };
}

/** Drop the file on the window, as a user would, and wait for the review's box. */
async function openAndReview(pm: ProjectManager, file: object): Promise<HTMLElement> {
  const ok = await pm.openDropped(new File([JSON.stringify(file)], "holes.rcam"));
  expect(ok).toBe(true);
  for (let i = 0; i < 400; i++) {
    const dlg = document.querySelector<HTMLElement>(".tp-dialog");
    if (dlg) return dlg;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the review box never opened");
}

const opsOf = (doc: CADDocument) => doc.operations.map((o) => [o.name, o.type, o.side, o.entityIds]);

afterEach(() => {
  closeAllModals();
  // Every edit arms the 2 s autosave, which writes to IndexedDB: disarm it, or it
  // fires after the test is gone.
  for (const pm of managers.splice(0)) {
    const t = (pm as unknown as { autosaveTimeout: number | null }).autosaveTimeout;
    if (t !== null) clearTimeout(t);
  }
  document.body.innerHTML = "";
});

describe("the check behind the box carries the fix", () => {
  it("an end mill smaller than a hole: the lint issue names the drill and only the bigger hole", () => {
    const { file, big } = drillFile();
    const lint = checkRcamText(JSON.stringify(file)).issues.filter((i) => i.fix);
    expect(lint).toHaveLength(1);
    expect(lint[0].check).toBe("lint");
    expect(lint[0].fix).toEqual({ kind: "drill-to-profile-inside", opId: "drill-1", entityIds: [big] });
  });

  it("a twist drill: the warning is still there, with no fix on it", () => {
    const { file } = drillFile("drill");
    const issues = checkRcamText(JSON.stringify(file)).issues;
    // The control: the same warning, so a missing fix is the fix's rule, not a missing finding.
    expect(issues.some((i) => i.check === "lint" && /to size with Profile \(inside\)/.test(i.message))).toBe(true);
    expect(issues.filter((i) => i.fix)).toEqual([]);
  });
});

describe("the box that reviews a file just opened", () => {
  it("offers the fix, and taking it moves the big hole to a Profile (inside) as one undo step", async () => {
    const { pm, doc } = manager();
    const { file, big, small } = drillFile();
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (s: string) => {
          copied = s;
        },
      },
      configurable: true,
    });

    const dlg = await openAndReview(pm, file);
    expect(dlg.textContent).toMatch(/opened with/);
    const buttons = [...dlg.querySelectorAll<HTMLButtonElement>(".tp-dialog-action")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Cut 1 hole to size with Profile (inside)"]);
    const before = JSON.stringify(doc.snapshot());

    buttons[0].click();
    await new Promise((r) => setTimeout(r, 0));

    expect(document.querySelector(".tp-dialog")).toBeNull();
    expect(opsOf(doc)).toEqual([
      ["Screw holes", "drill", "outside", [small]],
      ["Profile (inside) 1", "profile", "inside", [big]],
    ]);
    expect(document.querySelector(".toast")?.textContent).toMatch(/Moved 1 hole out of "Screw holes"/);
    // The fix, not the box's other button: nothing went to the clipboard.
    expect(copied).toBe("");

    pm.undoRedo("undo");
    expect(JSON.stringify(doc.snapshot())).toBe(before);
  });

  it("a twist drill: the box lists the warning with no fix button", async () => {
    const { pm } = manager();
    const dlg = await openAndReview(pm, drillFile("drill").file);
    expect(dlg.textContent).toMatch(/to size with Profile \(inside\)/);
    expect(dlg.querySelector(".tp-dialog-action")).toBeNull();
  });

  it("says nothing of how deep a pass is: that is for export, not a fault in the file", async () => {
    for (const material of [undefined, "hardwood"] as const) {
      const from = new CADDocument({ width: 200, height: 150 });
      applyFile(from, drillFile("drill").file);
      const em = loadLibrary().find((x) => x.id === "builtin-em-3175")!;
      from.tools.push({ ...em });
      from.operations.push({
        ...from.operations[0],
        id: "deep",
        name: "Cut out",
        type: "profile",
        side: "inside",
        toolId: em.id,
        toolType: em.toolType,
        diameter: em.diameter,
        stepdown: 6,
      } as CAMOperation);
      from.material = material;
      const job = serializeDoc(from, "holes");
      // The control: the check does find it, and the CLI and the assistant still say so.
      expect(checkRcamText(JSON.stringify(job)).issues.some((i) => /per pass is deeper/.test(i.message))).toBe(true);
      const dlg = await openAndReview(manager().pm, job);
      // Its other findings are still listed, so the box is there for them.
      expect(dlg.textContent).toMatch(/\[lint\]/);
      expect(dlg.textContent).not.toMatch(/per pass is deeper/);
      closeAllModals();
      document.body.innerHTML = "";
    }
  });

  it("the drill edited before the button is taken: nothing changes, and the toast says why", async () => {
    const { pm, doc } = manager();
    const { file, big } = drillFile();
    const dlg = await openAndReview(pm, file);
    // The big hole leaves the drill while the box is up.
    const drill = doc.operations[0];
    drill.entityIds = drill.entityIds.filter((id) => id !== big);
    const before = JSON.stringify(doc.snapshot());

    dlg.querySelector<HTMLButtonElement>(".tp-dialog-action")?.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(JSON.stringify(doc.snapshot())).toBe(before);
    expect(pm.history.canUndo).toBe(false);
    expect(document.querySelector(".toast")?.textContent).toMatch(/Nothing changed/);
  });
});

describe("the buttons, when there is more than one", () => {
  it("each names the toolpath it is for; a lone one does not", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.operations.push(
      { ...DEFAULTS, id: "a", name: "Screw holes", type: "drill", side: "outside", entityIds: [] } as CAMOperation,
      { ...DEFAULTS, id: "b", name: "Dowel holes", type: "drill", side: "outside", entityIds: [] } as CAMOperation,
    );
    const fix = (opId: string, n: number) => ({
      kind: "drill-to-profile-inside" as const,
      opId,
      entityIds: Array.from({ length: n }, (_, i) => `${opId}${i}`),
    });
    const two = lintFixActions([fix("a", 1), fix("b", 2)], doc, () => {});
    expect(two.map((a) => a.label)).toEqual([
      '"Screw holes": Cut 1 hole to size with Profile (inside)',
      '"Dowel holes": Cut 2 holes to size with Profile (inside)',
    ]);
    const one = lintFixActions([fix("b", 2)], doc, () => {});
    expect(one.map((a) => a.label)).toEqual(["Cut 2 holes to size with Profile (inside)"]);
  });
});
