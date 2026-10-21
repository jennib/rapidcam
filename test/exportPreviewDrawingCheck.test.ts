// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { openExportPreview } from "../src/ui/exportPreviewDialog";
import type { DrawingCheckSummary } from "../src/cam/drawingCheck";

/**
 * A drawing-check finding can be judged not to be one. The dismiss hides that row
 * only; the other findings stay, and the dismissal is not stored anywhere.
 */

afterEach(() => {
  document.body.innerHTML = "";
});

const SUMMARY: DrawingCheckSummary = {
  judged: 2,
  total: 2,
  findings: [
    { op: "Cut panel", kind: "outside", cells: 40, entityIds: ["e1"] },
    { op: "Pocket", kind: "missing", cells: 25, entityIds: ["e2"] },
  ],
  overshoot: [],
  skipped: [],
};

function open(): void {
  void openExportPreview({
    filename: "job.nc",
    opCount: 2,
    stockLabel: "100 × 80 × 10mm",
    findings: [],
    estimatedSeconds: 60,
    drawingCheck: { summary: SUMMARY },
  });
}

function findingRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(".export-drawing-check .export-finding")];
}

function dismissButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>(".export-drawing-check button.btn")].filter(
    (b) => b.textContent === "Not a problem",
  );
}

test("each finding has a not-a-problem button, and clicking it hides only that finding", () => {
  open();
  expect(findingRows()).toHaveLength(2);
  expect(dismissButtons()).toHaveLength(2);

  dismissButtons()[0].click();

  expect(findingRows()).toHaveLength(1);
  expect(findingRows()[0].textContent).toContain("Pocket");
  expect(dismissButtons()).toHaveLength(1);
});

test("the dismissal is not stored: a new preview shows every finding again", () => {
  open();
  dismissButtons()[0].click();
  document.body.innerHTML = "";
  open();
  expect(findingRows()).toHaveLength(2);
});
