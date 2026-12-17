// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { EDITING_KEYS } from "../src/ui/shortcutOverlay";
import { en } from "../src/i18n/locales/en";
import { es } from "../src/i18n/locales/es";
import { fr } from "../src/i18n/locales/fr";
import { zh } from "../src/i18n/locales/zh";
import { withMod } from "../src/shell/platformKeys";
import { captionShort, command, primaryBinding } from "../src/shell/commands";

/**
 * A chord is written once, as `Mod+Z`, and shown as `Ctrl+Z` on Windows and Linux
 * or `⌘Z` on a Mac. The key handling already accepts Ctrl OR Cmd, so this is
 * labels only: a Mac user pressing ⌘Z was always undoing, and was shown "Ctrl+Z".
 *
 * A gesture hint ("hold Ctrl to skip snapping") is NOT a chord. The tools read
 * `ev.ctrlKey` alone, so on a Mac ⌘ does not do it, and the Ctrl there stays.
 */

const realDesktop = (window as unknown as { rcamDesktop?: unknown }).rcamDesktop;
const realPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");

function asMac(): void {
  (window as unknown as { rcamDesktop?: unknown }).rcamDesktop = { platform: "darwin" };
}

afterEach(() => {
  (window as unknown as { rcamDesktop?: unknown }).rcamDesktop = realDesktop;
  // `platform` is a getter on Navigator.prototype, so there is usually no OWN
  // descriptor to put back: a test that defined one left every later test on a
  // Mac until it was deleted.
  if (realPlatform) Object.defineProperty(navigator, "platform", realPlatform);
  else delete (navigator as unknown as { platform?: string }).platform;
});

describe("withMod: a chord reads as the platform's own modifier", () => {
  it("shows Ctrl on Windows and Linux, the default", () => {
    expect(withMod("Mod+Z")).toBe("Ctrl+Z");
    expect(withMod("Mod+Shift+J")).toBe("Ctrl+Shift+J");
  });

  it("shows ⌘ on a Mac, with the Shift glyph in macOS order", () => {
    asMac();
    expect(withMod("Mod+Z")).toBe("⌘Z");
    expect(withMod("Mod+Shift+J")).toBe("⌘⇧J");
  });

  it("a Mac with no desktop bridge is still a Mac, from the browser", () => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
    expect(withMod("Mod+B")).toBe("⌘B");
  });

  it("a gesture hint keeps its Ctrl on every platform, because the code reads ctrlKey only", () => {
    asMac();
    expect(withMod("hold Ctrl to skip snapping")).toBe("hold Ctrl to skip snapping");
    expect(withMod("Ctrl+click = pick points")).toBe("Ctrl+click = pick points");
  });

  it("control: text with no chord in it is left exactly as written", () => {
    asMac();
    expect(withMod("Undo")).toBe("Undo");
  });
});

/**
 * The Edit and right-click menus printed `^C` and `^⇧J` on every platform while
 * the File menu beside them printed `Ctrl+S`. `^` is Control in macOS notation —
 * not the ⌘ these chords are pressed with there — and nobody's way of writing
 * Ctrl on Windows. The menu row's short caption now follows the platform too.
 */
describe("captionShort: a menu row's chord reads as the platform writes it", () => {
  const explode = () => primaryBinding(command("explode"));
  const copy = () => primaryBinding(command("copy"));

  it("spells Ctrl out on Windows and Linux, as the File menu does", () => {
    expect(captionShort(copy())).toBe("Ctrl+C");
    expect(captionShort(explode())).toBe("Ctrl+Shift+J");
  });

  it("uses ⌘ (never ^, which is Control) on a Mac", () => {
    asMac();
    expect(captionShort(copy())).toBe("⌘C");
    expect(captionShort(explode())).toBe("⌘⇧J");
  });

  it("control: a key with no modifier keeps its short name on both", () => {
    expect(captionShort(primaryBinding(command("delete")))).toBe("Del");
    asMac();
    expect(captionShort(primaryBinding(command("delete")))).toBe("Del");
  });
});

describe("every chord in the shipped text is written as Mod+", () => {
  const dicts = { en, es, fr, zh };

  function strings(node: unknown, out: string[] = []): string[] {
    if (typeof node === "string") out.push(node);
    else if (node && typeof node === "object") for (const v of Object.values(node)) strings(v, out);
    return out;
  }

  for (const [name, dict] of Object.entries(dicts)) {
    it(`${name}: no literal Ctrl+<key> chord, so a Mac never sees a Ctrl label`, () => {
      const literal = strings(dict).filter((s) => /Ctrl\+[A-Z0-9]/.test(s));
      expect(literal, `${name} still has a literal Ctrl chord`).toEqual([]);
    });
    it(`${name}: no caret chord (^B), which a Mac reads as Control and Windows as nothing`, () => {
      const caret = strings(dict).filter((s) => /\^(⇧)?[A-Z0-9]\b/.test(s));
      expect(caret, `${name} still has a ^ chord`).toEqual([]);
    });
  }

  it("the shortcut reference rows are written as Mod+ too", () => {
    const literal = EDITING_KEYS.filter(([keys]) => /Ctrl\+[A-Z0-9]/.test(keys));
    expect(literal).toEqual([]);
  });

  it("control: the guard does see a literal Ctrl chord when there is one", () => {
    expect(/Ctrl\+[A-Z0-9]/.test("Close the Design Tree (Ctrl+B)")).toBe(true);
    expect(/Ctrl\+[A-Z0-9]/.test("hold Ctrl to skip snapping")).toBe(false);
    expect(/\^(⇧)?[A-Z0-9]\b/.test("Design Tree (^B)")).toBe(true);
    expect(/\^(⇧)?[A-Z0-9]\b/.test("Design Tree (Mod+B)")).toBe(false);
  });
});
