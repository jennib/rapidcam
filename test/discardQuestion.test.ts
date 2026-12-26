// @vitest-environment happy-dom
/**
 * Opening another project asks before it throws a drawing away. It asked about a drawing
 * that was already saved too, and a question with nothing behind it teaches people to
 * click Discard.
 */
import { beforeEach, expect, test, vi } from "vitest";
import { serializeDoc } from "../src/io/fileio";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

const asked = vi.hoisted(() => vi.fn(async () => false));
vi.mock("../src/ui/modal", async (original) => ({
  ...(await original<typeof import("../src/ui/modal")>()),
  confirmDialog: asked,
}));

const other = () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  doc.add(new CircleEntity({ x: 50, y: 50 }, 10));
  return new File([JSON.stringify(serializeDoc(doc, "other"))], "other.rcam");
};

function project(): { doc: CADDocument; pm: ProjectManager } {
  const doc = new CADDocument({ width: 300, height: 200 });
  const nothing = () => {};
  const pm = new ProjectManager(doc, {
    ...{ onDocumentChange: nothing, onDirtyChanged: nothing, onSolve: nothing },
    ...{ onFitView: nothing, onCloseEditors: nothing, onDiagnostics: nothing },
  });
  return { doc, pm };
}

beforeEach(() => {
  localStorage.clear();
  asked.mockClear();
});

test("a changed drawing is asked about, and stays when the answer is no", async () => {
  const { doc, pm } = project();
  doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 60 }));
  expect(await pm.openDropped(other())).toBe(false);
  expect(asked).toHaveBeenCalledTimes(1);
  expect(doc.entities.some((e) => e.type === "rectangle")).toBe(true);
});

test("an opened drawing nobody touched is not", async () => {
  const { doc, pm } = project();
  expect(await pm.openDropped(other())).toBe(true);
  expect(await pm.openDropped(other())).toBe(true);
  expect(asked).not.toHaveBeenCalled();
  doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 60 }));
  expect(await pm.openDropped(other())).toBe(false);
  expect(asked).toHaveBeenCalledTimes(1);
});

test("a drawing recovered from a draft is, until it is saved", async () => {
  const { doc, pm } = project();
  doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 60 }));
  await (pm as unknown as { flushAutosave(): Promise<void> }).flushAutosave();
  // The next start: a new page, which picks the draft up and counts it as unchanged.
  const next = project();
  await next.pm.restoreDraft();
  expect(next.doc.entities.some((e) => e.type === "rectangle")).toBe(true);
  expect(next.pm.isDirty).toBe(false);
  expect(await next.pm.openDropped(other())).toBe(false);
  expect(asked).toHaveBeenCalledTimes(1);
});
