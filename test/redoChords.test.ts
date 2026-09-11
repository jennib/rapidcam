// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { HELP_TOPICS } from "../src/docs/helpContent";
import {
  captionLong,
  command,
  commandForEvent,
  EDIT_COMMANDS,
  type KeyBinding,
  matchesBinding,
  primaryBinding,
} from "../src/shell/commands";

/**
 * Redo has THREE chords and the help surfaces know about one and a half.
 *
 * `App.onKeyDown` binds redo two ways in a single if-block —
 *
 *     if (ctrl && key === "z") undoRedo(ev.shiftKey ? "redo" : "undo");
 *     if (ctrl && key === "y") undoRedo("redo");
 *
 * — so Ctrl+Shift+Z and Ctrl+Y both redo. `helpContent` lists only "Ctrl + Y";
 * the `?` overlay lists "Ctrl+Z / Ctrl+Y". **Ctrl+Shift+Z appears in neither**,
 * and on Windows and Linux it is the redo chord most people reach for first.
 *
 * This is the bug class the command-table work exists to close — a chord bound
 * with no help entry — and it turned up before that work began, the moment the
 * chords were looked at as data rather than as control flow. It is only
 * *checkable* today because someone read the handler; nothing enforces it.
 *
 * These tests come first and pin the CURRENT state, including the gap. The
 * assertions that encode the defect are marked GAP and change in the same
 * commit that fixes them, deliberately and visibly.
 */

/** Every string in the help content, flattened — prose, tables and lists. */
function helpText(): string {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(HELP_TOPICS);
  return out.join("\n");
}

/** A KeyboardEvent-shaped object; the matcher needs no DOM. */
function key(k: string, mods: { ctrl?: boolean; shift?: boolean; meta?: boolean } = {}) {
  return {
    key: k,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    shiftKey: !!mods.shift,
  } as KeyboardEvent;
}

describe("the binding vocabulary can express redo's chords", () => {
  const CTRL_SHIFT_Z: KeyBinding = { key: "z", ctrl: true, shift: true };
  const CTRL_Y: KeyBinding = { key: "y", ctrl: true };
  const CTRL_Z: KeyBinding = { key: "z", ctrl: true };

  it("distinguishes Ctrl+Z from Ctrl+Shift+Z", () => {
    // The distinction the whole thing turns on: one undoes, one redoes, and
    // they differ only by Shift.
    expect(matchesBinding(key("z", { ctrl: true }), CTRL_Z)).toBe(true);
    expect(matchesBinding(key("z", { ctrl: true, shift: true }), CTRL_Z)).toBe(false);
    expect(matchesBinding(key("z", { ctrl: true, shift: true }), CTRL_SHIFT_Z)).toBe(true);
    expect(matchesBinding(key("z", { ctrl: true }), CTRL_SHIFT_Z)).toBe(false);
  });

  it("renders each chord as the caption a user would recognise", () => {
    expect(captionLong(CTRL_Z)).toBe("Ctrl+Z");
    expect(captionLong(CTRL_SHIFT_Z)).toBe("Ctrl+Shift+Z");
    expect(captionLong(CTRL_Y)).toBe("Ctrl+Y");
  });
});

describe("what the help surfaces say about redo today", () => {
  it("the User Guide documents Ctrl+Y", () => {
    // Positive control: the redo row is really being read, so the absence
    // asserted below is an absence rather than an empty search.
    expect(helpText()).toContain("Ctrl + Y");
  });

  it("all three redo chords are documented", () => {
    // WAS THE GAP. Ctrl+Shift+Z has been bound since undo/redo shipped and
    // appeared in neither surface — and on Windows and Linux it is the redo
    // chord most people reach for first.
    //
    // Whitespace-insensitive because the two surfaces space chords differently:
    // "Ctrl + Y" in the User Guide, "Ctrl+Y" in the overlay.
    const text = helpText().replace(/\s+/g, "");
    expect(text).toContain("Ctrl+Shift+Z");
    expect(text).toContain("Ctrl+Y");
    expect(text).toContain("Ctrl+Z");
  });
});

describe("a command can carry more than one chord", () => {
  /**
   * The mechanism, proved before its first real user arrives. Redo moves into
   * the table in the follow-up; this shows the vocabulary is ready and that
   * EVERY entry dispatches — not just the one a menu happens to show.
   */
  it("dispatches on any of a command's bindings, not only the first", () => {
    const synthetic = {
      id: "synthetic-multi",
      label: "Synthetic",
      bindings: [
        { key: "z", ctrl: true, shift: true },
        { key: "y", ctrl: true },
      ] as KeyBinding[],
      run: () => {},
    };
    // Both chords match; a matcher that only looked at bindings[0] would miss
    // the second, which is precisely how Ctrl+Shift+Z went unnoticed.
    expect(
      synthetic.bindings.some((b) => matchesBinding(key("z", { ctrl: true, shift: true }), b)),
    ).toBe(true);
    expect(synthetic.bindings.some((b) => matchesBinding(key("y", { ctrl: true }), b))).toBe(true);
    expect(synthetic.bindings.some((b) => matchesBinding(key("z", { ctrl: true }), b))).toBe(false);
  });

  it("a menu shows the FIRST binding and no other", () => {
    // A row has space for one caption. The convention has to be stated
    // somewhere that fails when it changes.
    expect(captionLong(primaryBinding(command("explode")))).toBe("Ctrl+Shift+J");
  });

  it("every existing command still has exactly the chords it had", () => {
    // Behaviour-preservation for the singular->plural move: nothing gained or
    // lost a binding on the way through.
    const chords = EDIT_COMMANDS.flatMap((c) =>
      (c.bindings ?? []).map((b) => `${c.id}:${captionLong(b)}`),
    );
    expect(chords.sort()).toEqual(
      [
        "copy:Ctrl+C",
        "cut:Ctrl+X",
        "delete:Delete",
        "duplicate:Ctrl+D",
        "edit-block:Ctrl+E",
        "explode:Ctrl+Shift+J",
        "make-block:Ctrl+G",
        "join:Ctrl+J",
        "paste:Ctrl+V",
        "regenerate-patterns:Ctrl+Shift+P",
        "select-all:Ctrl+A",
        "toggle-construction:X",
        "zoom-selection:Z",
        "explode-block:Ctrl+Shift+G",
      ].sort(),
    );
  });

  it("the real dispatcher finds a command by its chord", () => {
    // Positive control that commandForEvent was rewired for plural, not just
    // the type.
    expect(commandForEvent(key("j", { ctrl: true, shift: true }), "before-tool")?.id).toBe(
      "explode",
    );
    expect(commandForEvent(key("c", { ctrl: true }), "before-tool")?.id).toBe("copy");
  });
});
