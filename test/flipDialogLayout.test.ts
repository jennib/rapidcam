// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { openFlipDialog } from "../src/ui/flipDialog";

/**
 * The flip dialog's pin fields run together as inline text.
 *
 * Found screenshotting the two-sided guide: "Pin diameter (mm) [6] Pin depth into spoilboard (mm)"
 * on one line with the next field's box on the line below. Every row is a flex <label> whose
 * `display:flex` is set inline by the row helper; `update()` then showed the three pin rows with
 * `style.display = ""`, which does not mean "visible" for an element whose display was set inline:
 * it DELETES that declaration, and a <label> falls back to inline. The first three rows (never
 * touched by `update`) were fine, which is why it looked like a styling accident rather than a bug.
 *
 * happy-dom has no layout, but it does keep inline styles, and the declaration is what was lost.
 */

const labels = () => [...document.querySelectorAll<HTMLElement>(".tp-dialog-body label")];
const rowFor = (text: string) => labels().find((l) => l.textContent?.includes(text));
const enable = () => {
  const box = document.querySelector<HTMLInputElement>('.tp-dialog-body input[type="checkbox"]');
  if (!box) throw new Error("no enable checkbox");
  box.checked = true;
  box.dispatchEvent(new Event("change"));
};
/** A real <select> fires `input` and then `change` when an option is picked; the dialog listens for `input`. */
const pick = (sel: HTMLSelectElement, value: string) => {
  sel.value = value;
  sel.dispatchEvent(new Event("input"));
  sel.dispatchEvent(new Event("change"));
};
const regSelect = () =>
  [...document.querySelectorAll<HTMLSelectElement>(".tp-dialog-body select")].find((s) =>
    [...s.options].some((o) => o.value === "pins"),
  );

describe("the flip dialog's pin rows", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    openFlipDialog({
      doc: new CADDocument({ width: 200, height: 120 }),
      onPreview: () => {},
      onDone: () => {},
    });
  });

  it("are flex rows, like the rows above them, once two-sided is enabled", () => {
    enable();
    for (const text of ["Pin diameter", "Pin depth into spoilboard", "Pin inset from edge"]) {
      const row = rowFor(text);
      expect(row, text).toBeTruthy();
      expect(getComputedStyle(row as HTMLElement).display, text).toBe("flex");
    }
  });

  it("control: the rows that update() never touches are flex too", () => {
    enable();
    for (const text of ["Enable two-sided", "Flip direction", "Registration"]) {
      expect(getComputedStyle(rowFor(text) as HTMLElement).display, text).toBe("flex");
    }
  });

  it("are hidden when registration is None, and come back as flex rows when it is Pins again", () => {
    enable();
    const sel = regSelect();
    if (!sel) throw new Error("no registration select");
    pick(sel, "none");
    expect(getComputedStyle(rowFor("Pin diameter") as HTMLElement).display).toBe("none");

    pick(sel, "pins");
    for (const text of ["Pin diameter", "Pin depth into spoilboard", "Pin inset from edge"]) {
      expect(getComputedStyle(rowFor(text) as HTMLElement).display, text).toBe("flex");
    }
  });
});
