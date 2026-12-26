// @vitest-environment happy-dom
/**
 * A menu may not advertise a single-key shortcut that a drawing tool owns.
 *
 * Found by driving the app: the View menu showed "Fit View  F", but pressing F
 * selected the Fillet tool — `tools/shortcuts.ts` binds "f" and wins. The help
 * text (`docs/helpContent.ts`) had it right all along: "There is no single-key
 * shortcut — F is the Fillet tool." The menu was the surface telling the lie.
 *
 * This guards the CLAIM rather than the letter F: any single-key hint this menu
 * grows must not collide with the TOOLS table, whichever key it is.
 */
import { describe, expect, it } from "vitest";
import { ViewMenu } from "../src/ui/viewMenu";
import { TOOLS } from "../src/tools/shortcuts";

function openMenu(): HTMLElement {
  document.body.innerHTML = "";
  const host = document.createElement("div");
  document.body.appendChild(host);
  new ViewMenu(host, {
    onFit: () => {},
    onZoomSelection: () => {},
    hasSelection: () => true,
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
    cuts: () => ({
      available: true,
      shown: false,
      turned: false,
      playable: true,
      playing: false,
      autoTop: true,
      toggle: () => {},
      toggleTurn: () => {},
      togglePlay: () => {},
      toggleAutoTop: () => {},
    }),
  });
  (host.querySelector("button") as HTMLButtonElement).click();
  return document.querySelector(".fmenu-dropdown") as HTMLElement;
}

describe("View menu keyboard hints", () => {
  it("renders its items", () => {
    const labels = [...openMenu().querySelectorAll(".fmenu-item")].map((e) =>
      (e.textContent ?? "").trim(),
    );
    // Positive control: without this, an empty menu would pass the guard below.
    expect(labels.some((l) => /Fit View/.test(l))).toBe(true);
    expect(labels.length).toBeGreaterThan(2);
  });

  it("advertises no single-key shortcut that a drawing tool already owns", () => {
    const toolKeys = new Set(
      Object.values(TOOLS)
        .map((t) => (t as { key?: string }).key)
        .filter((k): k is string => !!k)
        .map((k) => k.toLowerCase()),
    );
    expect(toolKeys.size).toBeGreaterThan(5); // positive control on the table itself

    const hints = [...openMenu().querySelectorAll(".fmenu-kbd")].map((e) =>
      (e.textContent ?? "").trim(),
    );
    for (const hint of hints) {
      if (hint.length !== 1) continue; // F11 and the like are not tool keys
      expect(toolKeys.has(hint.toLowerCase())).toBe(false);
    }
  });
});
