// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { ProjectManager } from "../src/io/projectManager";

/**
 * A new project must not be named after the drawing it just discarded.
 *
 * `documentClear.test.ts` already guards this bug class — "New Project inherits
 * the old drawing's CAM state" — but only over `CADDocument.clear()`. The file
 * name is not a document field; it lives on ProjectManager, so it sat outside
 * that guard and kept being inherited.
 *
 * What makes it more than cosmetic in a CAM app: the exported program's name is
 * built from the project name. Start a new job from an open one, accept the
 * dialog, and the G-code lands on the machine as `OldPart_all_<date>.nc` — two
 * unrelated programs sharing a base name on the same SD card.
 *
 * Every comparable tool names a fresh document freshly: Fusion "Untitled",
 * AutoCAD "Drawing1", Word "Document1". The name is still an editable field in
 * the dialog, so carrying it is a one-keystroke choice rather than a default.
 */
describe("New Project naming", () => {
  let doc: CADDocument;
  let pm: ProjectManager;

  beforeEach(() => {
    document.body.innerHTML = "";
    doc = new CADDocument({ width: 400, height: 300 });
    pm = new ProjectManager(doc, {
      onDocumentChange: () => {},
      onDirtyChanged: () => {},
      onSolve: () => {},
      onFitView: () => {},
      onCloseEditors: () => {},
      onDiagnostics: () => {},
    });
  });

  const dialogName = () =>
    (document.querySelector("#npd-backdrop .tp-name-input") as HTMLInputElement | null)?.value;
  const create = () =>
    (document.querySelector("#npd-backdrop .tp-apply-btn") as HTMLButtonElement).click();

  it("offers Untitled, not the name of the drawing being replaced", () => {
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    pm.currentFileName = "Bracket v1";

    pm.fileNew();
    expect(dialogName()).toBe("Untitled");

    create();
    expect(pm.currentFileName).toBe("Untitled");
  });

  it("still honours a name the user types", () => {
    pm.currentFileName = "Bracket v1";
    pm.fileNew();
    (document.querySelector("#npd-backdrop .tp-name-input") as HTMLInputElement).value =
      "Bracket v2";
    create();
    expect(pm.currentFileName).toBe("Bracket v2");
  });
});
