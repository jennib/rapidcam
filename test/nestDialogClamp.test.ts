// @vitest-environment happy-dom
/**
 * Nest parts on sheets, run from its dialog with a clamp on the job. The clamp
 * is not nested, but the stock it grips changes size, so it has to end on the
 * new sheet's edge; left on the old one it would lie across the nested parts.
 */
import { beforeEach, expect, test, vi } from "vitest";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { CADDocument, stockBox } from "../src/model/document";
import { PointEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";
import { openRenestDialog } from "../src/ui/nestDialog";

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

const RIGHT = 1;

async function nestWithClamp(stray: boolean) {
  const doc = new CADDocument({ width: 900, height: 700 });
  doc.stockRect = { x: 50, y: 60, width: 300, height: 200 };
  runGenerator(
    doc,
    GENERATORS["spoilboard-grid"],
    { gridWidth: 300, gridHeight: 200 },
    { createOps: true, paramExprs: { gridWidth: "stockWidth", gridHeight: "stockHeight" } },
  );
  const { group } = runGenerator(doc, GENERATORS.clamp, { edge: RIGHT, overhang: 12, reach: 40 });
  if (stray) doc.add(new PointEntity({ x: 600, y: 600 }));
  const clamp = () => doc.entities.find((e) => e.id === group.entityIds[0])!.bounds();
  const rightEdge = () => stockBox(doc).x + stockBox(doc).width;
  expect(clamp().min.x, "control: it grips the right edge").toBeCloseTo(rightEdge() - 12, 6);

  const undo = vi.fn();
  openRenestDialog({ doc, pushHistory: () => {}, undo, solve: () => void solve(doc) });
  const [w, h] = document.querySelectorAll<HTMLInputElement>(".tp-dialog input[type=text]");
  w.value = "500";
  h.value = "400";
  document.querySelector<HTMLButtonElement>(".tp-dialog .tp-apply-btn")!.click();
  await vi.waitFor(() => expect(document.querySelector(".toast")).not.toBeNull());
  expect(undo).not.toHaveBeenCalled();
  expect(stockBox(doc)).toMatchObject({ width: 500, height: 400 });
  return { clamp: clamp(), rightEdge: rightEdge(), notice: document.querySelector(".toast")!.textContent! };
}

test("the clamp grips the new sheet's edge, and is not counted as left behind", async () => {
  const { clamp, rightEdge, notice } = await nestWithClamp(false);
  expect(rightEdge).toBe(550);
  expect(clamp.min.x).toBeCloseTo(rightEdge - 12, 6);
  expect(notice).toContain("Nested 1 part on 1 sheet");
  expect(notice).not.toContain("outside every part");
});

test("something that is left behind is still counted, without the clamp", async () => {
  const { notice } = await nestWithClamp(true);
  expect(notice).toContain("1 item outside every part stays where it is.");
});
