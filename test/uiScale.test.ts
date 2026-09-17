// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import {
  applyUiScale,
  DEFAULT_UI_SCALE,
  getUiScale,
  scaleFactorOf,
  setUiScale,
  UI_SCALE_PROPERTY,
  UI_SCALES,
} from "../src/core/uiScale";

/**
 * The interface-size setting's state machine.
 *
 * What a unit test can hold here is the stored value and the custom property
 * that comes out of it. What it CANNOT hold is the thing the setting exists
 * for — that the chrome actually grows and the drawing does not — because
 * happy-dom performs no layout and resolves no stylesheet. That lives in
 * e2e/ui-scale.e2e.ts.
 *
 * The one behaviour worth being emphatic about is the junk path. A stored value
 * that is not one of the offered sizes must read as the default rather than
 * reach `style.setProperty`: `zoom: 40` is an app with no visible menu bar, and
 * therefore no visible way back to the menu that would undo it.
 */

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.removeProperty(UI_SCALE_PROPERTY);
});

describe("the offered sizes", () => {
  it("are distinct, ordered, and start at exactly 1", () => {
    // Control on the table itself. Everything below indexes into UI_SCALES, so
    // a table that had collapsed to one entry — or whose default no longer
    // appeared in it — would let the rest of this file pass while the menu
    // offered nothing.
    expect(UI_SCALES.length).toBeGreaterThanOrEqual(3);
    expect(UI_SCALES.map((o) => o.id)).toContain(DEFAULT_UI_SCALE);

    const factors = UI_SCALES.map((o) => o.scale);
    expect(new Set(factors).size, "two sizes with the same factor").toBe(factors.length);
    expect(
      [...factors].sort((a, b) => a - b),
      "sizes should be listed small to large",
    ).toEqual(factors);
    // The default must be a true no-op, or every user pays for the feature.
    expect(scaleFactorOf(DEFAULT_UI_SCALE)).toBe(1);
  });

  it("each carry a label and a percentage for the menu", () => {
    for (const o of UI_SCALES) {
      expect(o.label, `${o.id} has no label`).toMatch(/\S/);
      expect(o.percent, `${o.id} has no percentage`).toMatch(/^\d+%$/);
    }
  });
});

describe("reading the stored choice", () => {
  it("defaults when nothing is stored", () => {
    expect(getUiScale()).toBe(DEFAULT_UI_SCALE);
  });

  it("returns a stored choice", () => {
    localStorage.setItem(StorageKeys.uiScale, "larger");
    expect(getUiScale()).toBe("larger");
  });

  it("falls back to the default for a value that is not an offered size", () => {
    // Not hypothetical: a renamed id, a hand-edited localStorage, or an older
    // build that stored a number would all land here.
    for (const junk of ["", "huge", "1.3", "999", "null", "[object Object]"]) {
      localStorage.setItem(StorageKeys.uiScale, junk);
      expect(getUiScale(), `"${junk}" should not be honoured`).toBe(DEFAULT_UI_SCALE);
    }
  });
});

describe("applying a size", () => {
  it("writes the factor as a custom property", () => {
    const root = document.createElement("div");
    applyUiScale("larger", root);
    expect(root.style.getPropertyValue(UI_SCALE_PROPERTY)).toBe(String(scaleFactorOf("larger")));
  });

  it("persists and applies together", () => {
    setUiScale("large");
    expect(localStorage.getItem(StorageKeys.uiScale)).toBe("large");
    expect(document.documentElement.style.getPropertyValue(UI_SCALE_PROPERTY)).toBe(
      String(scaleFactorOf("large")),
    );
    // And survives a "reload" — the next read sees the stored value.
    expect(getUiScale()).toBe("large");
  });

  it("never emits a factor outside the offered range", () => {
    // The property goes straight into `zoom`. Anything unexpected here is a
    // layout the user cannot navigate out of.
    const root = document.createElement("div");
    for (const o of UI_SCALES) {
      applyUiScale(o.id, root);
      const applied = Number(root.style.getPropertyValue(UI_SCALE_PROPERTY));
      expect(applied).toBeGreaterThanOrEqual(1);
      expect(applied).toBeLessThanOrEqual(1.5);
    }
  });
});
