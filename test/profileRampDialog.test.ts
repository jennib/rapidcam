// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/**
 * The ramp angle of a profile, through the real Edit Toolpath dialog. The dialog
 * saved the angle for pockets only, so a profile that arrived with one (a cabinet
 * design program sets 45 to keep the veneer whole) lost it the first time it was opened
 * and applied, with nothing on screen to say so.
 */
beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

function edit(extra: Partial<CAMOperation>, machineKind: "mill" | "laser" = "mill") {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.machineKind = machineKind;
  const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 110, y: 110 }));
  doc.operations = [
    {
      id: "p",
      name: "Cut out",
      type: "profile",
      side: "outside",
      entityIds: [r.id],
      diameter: 6,
      depth: -12,
      stepdown: 6,
      feedrate: 3000,
      plungeRate: 1000,
      spindleSpeed: 18000,
      safeZ: 5,
      ...extra,
    } as CAMOperation,
  ];
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  [...host.querySelectorAll<HTMLButtonElement>(".tp-op-item button")]
    .find((b) => b.title === "Edit")
    ?.click();
  const dialog = document.querySelector<HTMLElement>(".tp-dialog");
  if (!dialog) throw new Error("edit dialog did not open");
  const row = [...dialog.querySelectorAll<HTMLElement>(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith("Plunge ramp angle"),
  );
  if (!row) throw new Error("no ramp row");
  return {
    row,
    input: row.querySelector("input") as HTMLInputElement,
    apply(): CAMOperation {
      const b = dialog.querySelector<HTMLButtonElement>(".tp-apply-btn");
      if (!b) throw new Error("no apply button");
      b.click();
      expect(document.querySelector(".tp-dialog"), "the dialog closed").toBeNull();
      return doc.operations[0];
    },
  };
}

test.each(["outside", "inside", "on"] as const)(
  "a profile (%s) shows its ramp angle and keeps it when applied",
  (side) => {
    const d = edit({ side, rampAngle: 45 });
    expect(d.row.style.display).not.toBe("none");
    expect(Number(d.input.value)).toBe(45);
    expect(d.apply().rampAngle).toBe(45);
  },
);

test("an angle typed on a profile is saved, and a blank one stays unset", () => {
  const typed = edit({});
  typed.input.value = "30";
  typed.input.dispatchEvent(new Event("input", { bubbles: true }));
  typed.input.dispatchEvent(new Event("change", { bubbles: true }));
  expect(typed.apply().rampAngle).toBe(30);

  expect(edit({}).apply().rampAngle).toBeUndefined();
});

test("a laser cut shows no ramp, and does not keep one", () => {
  const d = edit({ rampAngle: 45 }, "laser");
  let hidden = false;
  for (let e: HTMLElement | null = d.row; e; e = e.parentElement)
    if (e.style.display === "none") hidden = true;
  expect(hidden).toBe(true);
  expect(d.apply().rampAngle).toBeUndefined();
});
