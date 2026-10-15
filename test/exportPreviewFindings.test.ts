// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import type { LintFinding } from "../src/cam/lint";
import { openExportPreview } from "../src/ui/exportPreviewDialog";

/**
 * The main Generate G-code dialog lists the pre-flight findings. A finding that
 * names shapes must light those shapes on the canvas while the dialog is open,
 * and clicking its row must light just that finding's shapes. The per-op export
 * already did this (camExportService.preflight); the main path did not, so the
 * same error read differently depending on which button was pressed.
 */

afterEach(() => {
  document.body.innerHTML = "";
});

const ON_SHAPES: LintFinding = {
  code: "profile-outside-hole",
  severity: "error",
  message: `"Outline": 1 picked shape sits inside Plate.`,
  entityIds: ["e1", "e2"],
  opId: "op1",
};
const OTHER_SHAPES: LintFinding = {
  code: "pocket-needs-flat-tool",
  severity: "warning",
  message: `"Pocket 2" is loaded with a round tool.`,
  entityIds: ["e3"],
  opId: "op2",
};
const NO_SHAPES: LintFinding = {
  code: "out-of-bounds",
  severity: "error",
  message: "5 moves travel outside the stock.",
  line: 12,
};

function openWith(findings: LintFinding[], highlight?: (ids: ReadonlySet<string> | null) => void) {
  return openExportPreview({
    filename: "job.nc",
    opCount: 2,
    stockLabel: "100 × 80 × 10mm",
    findings,
    estimatedSeconds: 60,
    highlight,
  });
}

function backdrop(): HTMLElement {
  return document.querySelector<HTMLElement>(".tp-backdrop")!;
}

function findingRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(".export-finding")];
}

test("lights the shapes the findings name while the dialog is open", () => {
  const calls: (ReadonlySet<string> | null)[] = [];
  void openWith([ON_SHAPES, OTHER_SHAPES], (ids) => calls.push(ids));

  expect(backdrop().classList.contains("tp-backdrop--peek")).toBe(true);
  const lit = calls[calls.length - 1];
  expect([...(lit ?? [])].sort()).toEqual(["e1", "e2", "e3"]);
});

test("clicking a finding row lights only the shapes that row names", () => {
  const calls: (ReadonlySet<string> | null)[] = [];
  void openWith([ON_SHAPES, OTHER_SHAPES], (ids) => calls.push(ids));

  const rows = findingRows();
  expect(rows.length).toBe(2);
  rows[1].click();

  const lit = calls[calls.length - 1];
  expect([...(lit ?? [])]).toEqual(["e3"]);
});

test("a finding row that names shapes is a button, so it works from the keyboard", () => {
  void openWith([ON_SHAPES, NO_SHAPES], () => {});
  const [linked, plain] = findingRows();
  expect(linked.tagName).toBe("BUTTON");
  expect(plain.tagName).not.toBe("BUTTON");
});

test("Cancel clears the highlight and resolves false", async () => {
  const calls: (ReadonlySet<string> | null)[] = [];
  const done = openWith([ON_SHAPES], (ids) => calls.push(ids));
  document.querySelector<HTMLButtonElement>(".tp-dialog-footer button")!.click();

  expect(await done).toBe(false);
  expect(calls[calls.length - 1]).toBeNull();
});

test("control: findings with no shapes leave the canvas alone", () => {
  const calls: (ReadonlySet<string> | null)[] = [];
  void openWith([NO_SHAPES], (ids) => calls.push(ids));

  // The finding is still listed: the dialog did render, it just had nothing to light.
  expect(document.body.textContent).toContain("5 moves travel outside the stock.");
  expect(backdrop().classList.contains("tp-backdrop--peek")).toBe(false);
  expect(calls.filter((c) => c !== null)).toEqual([]);
});
