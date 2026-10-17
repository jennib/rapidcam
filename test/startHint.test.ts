// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { t } from "../src/i18n";
import { CADDocument, ORIGIN_ENTITY_ID } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { TOOLS } from "../src/tools/shortcuts";
import { isBlankDrawing, StartHint } from "../src/ui/startHint";

/**
 * The prompt on an empty drawing.
 *
 * Two properties. The full prompt shows on a drawing with nothing in it. Once
 * there are shapes but no toolpath, only the next step stays, as one line; it goes
 * when the first toolpath exists. A full prompt that stays after the first shape
 * is wallpaper, and one that is missing on a fresh project is the bug it exists to
 * fix. And the keys it names are the registry's, so it cannot advertise a shortcut
 * that has moved.
 */

function host(): { el: HTMLElement; hint: () => HTMLElement } {
  document.body.innerHTML = "";
  const el = document.createElement("main");
  document.body.appendChild(el);
  return { el, hint: () => el.querySelector(".start-hint") as HTMLElement };
}

describe("isBlankDrawing", () => {
  it("is true for a new document, whose only entity is the hidden origin point", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    expect(doc.entities.map((e) => e.id)).toContain(ORIGIN_ENTITY_ID);
    expect(isBlankDrawing(doc)).toBe(true);
  });

  it("is false once anything is drawn", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    expect(isBlankDrawing(doc)).toBe(false);
  });

  it("is false when there is a toolpath, even with nothing visible", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.operations.push({ id: "op1" } as unknown as CAMOperation);
    expect(isBlankDrawing(doc)).toBe(false);
  });
});

describe("StartHint", () => {
  let h: ReturnType<typeof host>;
  beforeEach(() => {
    h = host();
  });

  it("shows the whole prompt on a blank drawing, and the next step alone once a shape arrives", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    new StartHint(h.el, doc);
    expect(h.hint().hidden).toBe(false);
    expect(h.hint().classList.contains("start-hint-next-only")).toBe(false);

    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    doc.emitChange();
    // The next step stays while there are shapes and no toolpath: the one line
    // that says what comes after drawing. It is not the full prompt any more.
    expect(h.hint().hidden).toBe(false);
    expect(h.hint().classList.contains("start-hint-next-only")).toBe(true);

    doc.remove(line);
    doc.emitChange();
    expect(h.hint().classList.contains("start-hint-next-only")).toBe(false);
    expect(h.hint().hidden).toBe(false);
  });

  it("leaves the full prompt once a drawing tool is picked, so it never sits over the shape being drawn", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    let selecting = true;
    const hint = new StartHint(h.el, doc, () => selecting);
    expect(h.hint().hidden).toBe(false);

    // Picking the Rectangle tool: the drawing is still blank, but the user has started.
    selecting = false;
    hint.update();
    expect(h.hint().hidden).toBe(true);

    // Back on Select with nothing drawn: the prompt comes back.
    selecting = true;
    hint.update();
    expect(h.hint().hidden).toBe(false);
  });

  it("goes entirely once there is a toolpath to look at", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    new StartHint(h.el, doc);
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    doc.operations.push({ id: "op1" } as unknown as CAMOperation);
    doc.emitChange();
    expect(h.hint().hidden).toBe(true);
  });

  it("names the three steps: draw, bring a file, then toolpath and G-code", () => {
    new StartHint(h.el, new CADDocument({ width: 200, height: 150 }));
    const text = h.hint().textContent ?? "";
    expect(text).toContain(t("startHint.title"));
    expect(text).toContain(t("startHint.drop"));
    expect(text).toContain(t("cam.addToolpath"));
    expect(text).toContain(t("cam.generateGcode"));
  });

  it("takes the shortcut keys from the tool registry", () => {
    new StartHint(h.el, new CADDocument({ width: 200, height: 150 }));
    const shown = Array.from(h.hint().querySelectorAll("kbd")).map((k) => k.textContent);
    expect(shown).toEqual(
      [TOOLS.rect.key, TOOLS.circle.key, TOOLS.line.key].map((k) => k?.toUpperCase()),
    );
  });

  it("follows the registry when a shortcut moves (the keys are not typed in the hint)", () => {
    const original = TOOLS.rect.key;
    TOOLS.rect.key = "z";
    try {
      new StartHint(h.el, new CADDocument({ width: 200, height: 150 }));
      expect(h.hint().querySelector("kbd")?.textContent).toBe("Z");
    } finally {
      TOOLS.rect.key = original;
    }
  });

  it("never takes the pointer, so a click on it is a click on the canvas", () => {
    // happy-dom has no stylesheet, so assert the rule exists where the rule lives.
    // (The e2e checks it where it is computed.)
    const css = readFileSync("src/style.css", "utf8");
    const rule = css.match(/\.start-hint\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/pointer-events:\s*none/);
  });
});
