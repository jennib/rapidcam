// @vitest-environment happy-dom
/**
 * One control, one name.
 *
 * The preview toggle has two surfaces: the View-menu row and the floating
 * button over the canvas (plus its ✕ twin inside the pane). The row used to be
 * relabelled "Laser Preview" on a laser document while the button went on
 * saying "3D" / "Toggle 3D Preview", so a laser job offered no row called
 * "3D Preview" at all — reported as "when the project is set to laser, there is
 * no 3D preview". The pane opened fine; only the name was missing.
 *
 * The button's words live in `index.html`, which cannot import a constant, so
 * this is the seam where the two can drift apart again. Guard it by comparing
 * the rendered menu row to the markup — not by re-asserting either one's text.
 */
import { describe, expect, it } from "vitest";
// The shipped markup itself, inlined by Vite. `import.meta.url` is not a file
// URL under the happy-dom environment this file needs for the menu, so `?raw`
// is how the test reads the same index.html the build serves.
import indexHtml from "../index.html?raw";
import { PREVIEW_TOGGLE_LABEL, ViewMenu } from "../src/ui/viewMenu";

function openMenu(is3DVisible: boolean): HTMLElement {
  document.body.innerHTML = "";
  const host = document.createElement("div");
  document.body.appendChild(host);
  new ViewMenu(host, {
    onFit: () => {},
    onZoomSelection: () => {},
    hasSelection: () => true,
    onToggle3D: () => {},
    is3DVisible: () => is3DVisible,
    onToggleDimensions: () => {},
    areDimensionsVisible: () => true,
    onTogglePartNotes: () => {},
    arePartNotesVisible: () => true,
    onToggleToolpaths: () => {},
    areToolpathsVisible: () => true,
    onToggleSwath: () => {},
    isSwathVisible: () => false,
    onToggleRotaryWrap: () => {},
    isRotaryWrapVisible: () => false,
    isRotaryDoc: () => false,
  });
  (host.querySelector("button") as HTMLButtonElement).click();
  return document.querySelector(".fmenu-dropdown") as HTMLElement;
}

/** The menu rows, tick prefix stripped — what the user reads down the menu. */
function rows(is3DVisible = false): string[] {
  return [...openMenu(is3DVisible).querySelectorAll(".fmenu-item")].map((e) =>
    (e.textContent ?? "").replace("✓", "").trim(),
  );
}

describe("the preview toggle is called the same thing everywhere", () => {
  it("names the menu row from the shared constant, ticked or not", () => {
    // Positive control: the menu really rendered, so the match below is not
    // an empty list agreeing with everything.
    expect(rows().length).toBeGreaterThan(2);
    expect(rows(false)).toContain(PREVIEW_TOGGLE_LABEL);
    expect(rows(true)).toContain(PREVIEW_TOGGLE_LABEL);
  });

  it("gives the canvas buttons the same name as the menu row", () => {
    const html = indexHtml;
    // Control on the reader: both buttons are in the markup at all. A typo in
    // an id would otherwise let the assertions below pass on nothing.
    expect(html).toContain('id="floating-3d-btn"');
    expect(html).toContain('id="floating-3d-close-btn"');

    for (const [id, verb] of [
      ["floating-3d-btn", "Toggle"],
      ["floating-3d-close-btn", "Close"],
    ] as const) {
      const tag = html.match(new RegExp(`<button id="${id}"[^>]*>`))?.[0] ?? "";
      expect(tag, `${id} must be a single well-formed tag`).not.toBe("");
      expect(tag).toContain(`title="${verb} ${PREVIEW_TOGGLE_LABEL}"`);
      expect(tag).toContain(`aria-label="${verb} ${PREVIEW_TOGGLE_LABEL}"`);
    }
  });
});
