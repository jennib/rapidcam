// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLocaleSetting } from "../src/i18n";
import { openImageAdjustDialog } from "../src/ui/imageAdjustDialog";

/**
 * The picture dialog's words follow the machine.
 *
 * Found by dropping a picture on a flat-mill project to carve it: the dialog was titled "Adjust
 * Image for Engraving" and said "Dark = deeper/stronger burn", wording for a laser, to someone with a
 * router. Dark does mean deeper on a mill (the darkest pixel is the full depth, white is left at the
 * surface), so the fix is the verb, not the rule.
 */

const fakeImage = { name: "x.png", width: 4, height: 4, gray: new Uint8Array(16).fill(128) };

beforeEach(() => {
  // happy-dom has no canvas; the dialog only needs somewhere to draw its preview.
  HTMLCanvasElement.prototype.getContext = (() => ({
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => {},
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  setLocaleSetting("en");
});

afterEach(() => {
  document.getElementById("iad-backdrop")?.remove();
  setLocaleSetting("en");
});

const open = (opts?: { laser?: boolean }) => {
  openImageAdjustDialog(fakeImage, () => {}, opts);
  const root = document.getElementById("iad-backdrop");
  return {
    title: root?.querySelector("h3")?.textContent ?? "",
    note: root?.querySelector("p")?.textContent ?? "",
  };
};

describe("the picture dialog", () => {
  it("talks about burning and engraving for a laser", () => {
    const { title, note } = open({ laser: true });
    expect(title).toBe("Adjust Image for Engraving");
    expect(note).toContain("burn");
  });

  it("talks about carving and cutting for a router, and never mentions a burn", () => {
    const { title, note } = open({ laser: false });
    expect(title).toBe("Adjust Image for Carving");
    expect(note).toContain("deeper cut");
    expect(note).not.toMatch(/burn/i);
    expect(title).not.toMatch(/engrav/i);
  });

  it("keeps the laser wording when nobody says which machine, as it always had", () => {
    expect(open().title).toBe("Adjust Image for Engraving");
  });

  it("says it in every language, and the router version differs from the laser one", () => {
    for (const loc of ["es", "fr", "zh-CN"] as const) {
      document.getElementById("iad-backdrop")?.remove();
      setLocaleSetting(loc);
      const laser = open({ laser: true });
      document.getElementById("iad-backdrop")?.remove();
      const mill = open({ laser: false });
      expect(mill.title, loc).not.toBe(laser.title);
      expect(mill.note, loc).not.toBe(laser.note);
      // A missing key falls back to the key itself, which would read "imageAdjust.noteMill".
      expect(mill.title, loc).not.toContain("imageAdjust");
      expect(mill.note, loc).not.toContain("imageAdjust");
    }
  });
});
