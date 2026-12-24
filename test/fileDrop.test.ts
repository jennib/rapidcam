// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../src/i18n";
import { classifyDrop, type DropKind, installFileDrop } from "../src/ui/fileDrop";

/**
 * Dropping a file on the window.
 *
 * The property that matters is not "an SVG imports". It is that **a drop which
 * carries files is always cancelled**, because a page that does not cancel one
 * is replaced by the file in the browser's own viewer. That is why the
 * unsupported-file case below asserts `defaultPrevented` as well as "no
 * importer ran": the second alone would pass for a handler that quietly lets
 * the browser navigate away from the editor.
 */

describe("classifyDrop", () => {
  const cases: [string, string, DropKind | null][] = [
    ["part.rcam", "", "rcam"],
    ["part.rcam", "application/json", "rcam"],
    ["PART.RCAM", "", "rcam"],
    ["RapidCAM setup 2026-12-24.rcamsetup", "", "setup"],
    ["logo.svg", "image/svg+xml", "svg"],
    ["logo.svg", "", "svg"],
    // SVG's MIME type begins "image/", but a drawing is not a picture to carve.
    ["logo.unnamed", "image/svg+xml", "svg"],
    ["plate.dxf", "", "dxf"],
    ["PLATE.DXF", "application/dxf", "dxf"],
    ["model.stl", "", "stl"],
    ["model.STL", "model/stl", "stl"],
    ["photo.png", "image/png", "image"],
    ["photo.jpg", "image/jpeg", "image"],
    ["photo.jpeg", "", "image"],
    ["photo.webp", "", "image"],
    ["photo.bmp", "", "image"],
    ["photo.gif", "", "image"],
    ["no-extension", "image/png", "image"],
    // Formats the Insert-menu pickers do not offer must not be taken by a drop.
    ["job.nc", "", null],
    ["notes.txt", "text/plain", null],
    ["archive.zip", "application/zip", null],
    ["photo.tiff", "image/tiff", null],
    ["design.json", "application/json", null],
  ];
  for (const [name, mime, kind] of cases) {
    it(`${name} (${mime || "no type"}) → ${kind}`, () => {
      expect(classifyDrop(name, mime)).toBe(kind);
    });
  }
});

/** A drag event carrying `files`, or only text when none are given. */
function dragEvent(type: string, files: File[] | null, relatedTarget: EventTarget | null = null) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "dataTransfer", {
    value: {
      types: files ? ["Files"] : ["text/plain"],
      files: files ?? [],
      dropEffect: "none",
    },
  });
  Object.defineProperty(ev, "relatedTarget", { value: relatedTarget });
  document.dispatchEvent(ev);
  return ev;
}

const file = (name: string, type = "") => new File(["x"], name, { type });

describe("installFileDrop", () => {
  let dispose: () => void;
  let calls: { kind: DropKind; name: string }[];

  beforeEach(() => {
    document.body.innerHTML = "";
    calls = [];
    dispose = installFileDrop({
      onFile: (kind, f) => {
        calls.push({ kind, name: f.name });
        return undefined;
      },
    });
  });
  afterEach(() => {
    dispose();
    document.body.innerHTML = "";
  });

  const overlay = () => document.querySelector(".file-drop-overlay");
  const toasts = () => Array.from(document.querySelectorAll(".toast")).map((e) => e.textContent);

  it("hands a known file to the importer for its kind, and cancels the drop", () => {
    const ev = dragEvent("drop", [file("logo.svg", "image/svg+xml")]);
    expect(calls).toEqual([{ kind: "svg", name: "logo.svg" }]);
    expect(ev.defaultPrevented).toBe(true);
  });

  it("cancels a drop it cannot use, so the browser does not navigate to the file", () => {
    const ev = dragEvent("drop", [file("job.nc")]);
    expect(calls).toEqual([]);
    expect(ev.defaultPrevented).toBe(true);
    expect(toasts()).toContain(t("fileDrop.unsupported", { name: "job.nc" }));
  });

  it("leaves a drag with no files alone (rows dragged inside the app)", () => {
    const enter = dragEvent("dragenter", null);
    const over = dragEvent("dragover", null);
    const drop = dragEvent("drop", null);
    expect(enter.defaultPrevented).toBe(false);
    expect(over.defaultPrevented).toBe(false);
    expect(drop.defaultPrevented).toBe(false);
    expect(overlay()).toBeNull();
    expect(calls).toEqual([]);
  });

  it("must cancel dragover, or the drop event never fires", () => {
    const ev = dragEvent("dragover", [file("a.dxf")]);
    expect(ev.defaultPrevented).toBe(true);
  });

  it("shows the overlay while files are over the window, and removes it on leave and on drop", () => {
    dragEvent("dragenter", [file("a.dxf")]);
    expect(overlay()).not.toBeNull();
    dragEvent("dragenter", [file("a.dxf")]); // a child element
    dragEvent("dragleave", [file("a.dxf")], document.body); // leaving the child: still over
    expect(overlay()).not.toBeNull();
    dragEvent("dragleave", [file("a.dxf")], document.body);
    expect(overlay()).toBeNull();

    dragEvent("dragenter", [file("a.dxf")]);
    expect(overlay()).not.toBeNull();
    dragEvent("drop", [file("a.dxf")]);
    expect(overlay()).toBeNull();
  });

  it("removes the overlay when the pointer leaves the window, even with the counter off", () => {
    dragEvent("dragenter", [file("a.dxf")]);
    dragEvent("dragenter", [file("a.dxf")]);
    dragEvent("dragenter", [file("a.dxf")]);
    dragEvent("dragleave", [file("a.dxf")], null); // relatedTarget null = left the window
    expect(overlay()).toBeNull();
  });

  it("refuses the drop while an editor dialog is open, and says why", () => {
    const dlg = document.createElement("div");
    dlg.className = "tp-backdrop";
    document.body.appendChild(dlg);

    dragEvent("dragenter", [file("a.dxf")]);
    expect(overlay()).toBeNull();
    const over = dragEvent("dragover", [file("a.dxf")]);
    expect(
      (over as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect,
    ).toBe("none");
    const ev = dragEvent("drop", [file("a.dxf")]);
    expect(ev.defaultPrevented).toBe(true);
    expect(calls).toEqual([]);
    expect(toasts()).toContain(t("fileDrop.closeDialog"));
  });

  it("accepts a drop onto the start screen, which is not an editor dialog", () => {
    const welcome = document.createElement("div");
    welcome.className = "welcome-backdrop";
    document.body.appendChild(welcome);

    dragEvent("dragenter", [file("a.rcam")]);
    expect(overlay()).not.toBeNull();
    dragEvent("drop", [file("a.rcam")]);
    expect(calls).toEqual([{ kind: "rcam", name: "a.rcam" }]);
  });

  it("takes the first file it understands and says the rest were ignored", () => {
    dragEvent("drop", [file("job.nc"), file("plate.dxf"), file("logo.svg")]);
    expect(calls).toEqual([{ kind: "dxf", name: "plate.dxf" }]);
    expect(toasts()).toContain(t("fileDrop.oneAtATime", { name: "plate.dxf" }));
  });

  it("stops listening once disposed", () => {
    dispose();
    const ev = dragEvent("drop", [file("a.dxf")]);
    expect(calls).toEqual([]);
    expect(ev.defaultPrevented).toBe(false);
    dispose = installFileDrop({ onFile: vi.fn() });
  });
});
