// @vitest-environment happy-dom
/**
 * The guide draws `(Ctrl+B)` as a keyboard key. It used to draw EVERY bracketed
 * phrase that way, so "Vertical (outside)" showed a key named "outside".
 *
 * These read the guide as it is drawn, topic by topic, rather than the text it is
 * drawn from: the drawing is what was wrong.
 */
import { afterEach, describe, expect, it } from "vitest";
import { HELP_TOPICS } from "../src/docs/helpContent";
import { TOOL_SHORTCUTS } from "../src/tools/shortcuts";
import { showHelpDialog } from "../src/ui/helpDialog";
import { formatHelpText, isKeyPress } from "../src/ui/helpText";
import { closeAllModals } from "../src/ui/modal";

afterEach(() => closeAllModals());

/** Everything drawn as a key in the guide that is not one tool's own letter. */
const OTHER_KEYS = [
  "V / Esc", "X", "Esc", "Escape", "Enter", "Backspace", "Tab", "Space", "Shift", "Alt", "Ctrl",
  "Ctrl+B", "Ctrl+E", "Ctrl+G", "Ctrl+J", "Ctrl+X", "Ctrl+Shift+G", "Ctrl+Shift+J",
  "Space + Left Click Drag", "Middle Mouse Button", "Shift + Mouse Wheel", "Mouse Scroll Wheel",
  "Right Mouse Button", "Shift + Middle Mouse Button", "Y",
];

/** Each topic's page as drawn: the keys in it, and its words. */
function drawnTopics(): { keys: string[]; words: string }[] {
  return HELP_TOPICS.map((topic) => {
    showHelpDialog(topic.id);
    const page = document.querySelector(".help-content-viewport") as HTMLElement;
    const out = {
      keys: [...page.querySelectorAll(".help-kbd")].map((k) => k.textContent ?? ""),
      words: page.textContent ?? "",
    };
    closeAllModals();
    return out;
  });
}

describe("keys in the Help guide", () => {
  const drawn = drawnTopics();
  const keys = new Set(drawn.flatMap((d) => d.keys));

  it("draws only things you can press as keys", () => {
    const letters = Object.keys(TOOL_SHORTCUTS).map((k) => k.toUpperCase());
    const known = new Set([...letters, ...OTHER_KEYS]);
    expect([...keys].filter((k) => !known.has(k))).toEqual([]);
  });

  it("still draws every real shortcut as a key", () => {
    expect(OTHER_KEYS.filter((k) => !keys.has(k))).toEqual([]);
    // Select is quoted together with Esc, as "V / Esc".
    const letters = Object.keys(TOOL_SHORTCUTS).map((k) => k.toUpperCase()).filter((k) => k !== "V");
    expect(letters.length).toBeGreaterThan(15);
    expect(letters.filter((k) => !keys.has(k))).toEqual([]);
  });

  it("leaves bracketed words as they are written, brackets included", () => {
    const words = drawn.map((d) => d.words).join("\n");
    for (const phrase of ["(Type to Draw)", "(endpoints connected)", "(½ in)", "($H)"]) {
      expect(words).toContain(phrase);
    }
  });
});

describe("isKeyPress", () => {
  it.each(["F1", "?", "Ctrl+Shift+Z", "Cmd+S", "Shift+Click", "Delete", "V / Esc"])("%s is", (k) => {
    expect(isKeyPress(k)).toBe(true);
  });

  it.each(["M3", "G2/G3", "inside", "File", "+X", "WCS", "Shift = 45°", "Ctrl+", "½ in", "F value"])("%s is not", (k) => {
    expect(isKeyPress(k)).toBe(false);
  });

  it("draws a glyph badge and a key, and keeps the words between", () => {
    expect(formatHelpText("[H] Level (a line) with (Ctrl+B)")).toBe(
      '<span class="help-glyph">H</span> Level (a line) with <kbd class="help-kbd">Ctrl+B</kbd>',
    );
  });
});
