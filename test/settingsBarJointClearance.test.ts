// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { SettingsBar } from "../src/ui/settingsBar";
import { CADDocument } from "../src/model/document";

/**
 * Project Settings → Material → Joint clearance: the project's fit allowance,
 * the `fit` every generated joint's clearance follows.
 */

afterEach(() => {
  document.body.innerHTML = "";
});

function render(doc: CADDocument, onStockChanged: () => void = () => {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let pushes = 0;
  new SettingsBar(host, doc, () => pushes++, onStockChanged);
  return { host, pushes: () => pushes };
}

function group(host: HTMLElement, label: string): HTMLElement {
  const g = [...host.querySelectorAll(".settings-field-group")].find(
    (x) => x.querySelector("label")?.textContent === label,
  );
  if (!g) throw new Error(`no field labelled "${label}"`);
  return g as HTMLElement;
}

const input = (host: HTMLElement) => group(host, "Joint clearance").querySelector("input") as HTMLInputElement;

function type(el: HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event("change"));
}

test("it sits beside the thickness and shows the project's value", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.fitAllowance = 0.15;
  const { host } = render(doc);
  expect(input(host).value).toBe("0.15");
  // Same group as the thickness: both describe the board.
  expect(group(host, "Joint clearance").parentElement).toBe(group(host, "Thickness").parentElement);
});

test("typing a clearance stores it, as one undo step, and re-drives what follows it", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  let redriven = 0;
  const { host, pushes } = render(doc, () => redriven++);
  type(input(host), "0.25");
  expect(doc.fitAllowance).toBe(0.25);
  expect(pushes()).toBe(1);
  expect(redriven).toBe(1);
});

test("in an inch project it reads inches", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.displayUnit = "in";
  const { host } = render(doc);
  type(input(host), "0.01");
  expect(doc.fitAllowance).toBeCloseTo(0.254, 9);
});

test("a negative or unreadable entry changes nothing and puts the value back", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  const { host, pushes } = render(doc);
  type(input(host), "-1");
  type(input(host), "snug");
  expect(doc.fitAllowance).toBe(0.1);
  expect(pushes()).toBe(0);
  expect(input(host).value).toBe("0.10");
});

test("hidden where nothing follows it: a laser, a tufting frame", () => {
  for (const kind of ["laser", "tufting"] as const) {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.machineKind = kind;
    const { host } = render(doc);
    expect(group(host, "Joint clearance").style.display, kind).toBe("none");
  }
  const mill = new CADDocument({ width: 300, height: 200 });
  expect(group(render(mill).host, "Joint clearance").style.display).toBe("");
});
