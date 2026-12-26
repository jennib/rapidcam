// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  allChords,
  APP_COMMANDS,
  appCommand,
  appCommandForEvent,
  type AppCommandContext,
  chordForEvent,
} from "../src/shell/appCommands";
import { captionLong } from "../src/shell/commands";

/**
 * The eight chords that used to be inline `if`s in `App.onKeyDown`.
 *
 * This file began as a CHARACTERIZATION of them, and it pinned the only thing
 * that could be pinned at the time: the SOURCE TEXT of the handler. `App` needs
 * a canvas and a DOM to construct, so there was no way to assert what Ctrl+S did
 * except to read the file — the same crutch `helpContent.test.ts` was leaning on
 * and the reason this job existed.
 *
 * Those source-text assertions were rewritten here, in the commit that made them
 * unnecessary, into the data assertions below. That is the transition: a test
 * that had to read the implementation now reads the description. What it checks
 * is the same — these eight chords exist, they run the right thing, and they are
 * claimed before the active tool sees the key.
 *
 * Deliberately NOT commands, so the absence is a decision:
 *   - **Space** is a modal pan STATE needing the `keyup` half.
 *   - **The arrow-key nudge** is a continuous gesture — modifier-scaled steps
 *     and `ev.repeat` telling a held key from a tap.
 */

function key(k: string, mods: { ctrl?: boolean; shift?: boolean; meta?: boolean } = {}) {
  return {
    key: k,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    shiftKey: !!mods.shift,
  } as KeyboardEvent;
}

/** A context that records which session action a command asked for. */
function recordingContext(): { ctx: AppCommandContext; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    ctx: {
      undoRedo: (dir) => calls.push(`undoRedo:${dir}`),
      fileNew: () => calls.push("fileNew"),
      fileOpen: () => calls.push("fileOpen"),
      fileSave: () => calls.push("fileSave"),
      fileSaveAs: () => calls.push("fileSaveAs"),
      toggleDesignTree: () => calls.push("toggleDesignTree"),
      toggleCuts: () => calls.push("toggleCuts"),
      showHelp: () => calls.push("showHelp"),
      showShortcuts: () => calls.push("showShortcuts"),
    },
  };
}

describe("the session commands", () => {
  it("are exactly these ten, with these chords", () => {
    const rows = APP_COMMANDS.map(
      (c) => `${c.id}:${c.bindings.map((b) => captionLong(b)).join("/")}`,
    );
    expect(rows).toEqual([
      "undo:Ctrl+Z",
      "redo:Ctrl+Shift+Z/Ctrl+Y",
      "file-new:Ctrl+N",
      "file-open:Ctrl+O",
      "file-save:Ctrl+S",
      "file-save-as:Ctrl+Shift+S",
      "toggle-design-tree:Ctrl+B",
      "toggle-cuts:Y",
      "help:F1",
      "shortcuts:?",
    ]);
  });

  it("each chord runs the action its inline `if` used to run", () => {
    // The behaviour half of the old source-text assertions, now checkable.
    const cases: [KeyboardEvent, string][] = [
      [key("z", { ctrl: true }), "undoRedo:undo"],
      [key("z", { ctrl: true, shift: true }), "undoRedo:redo"],
      [key("y", { ctrl: true }), "undoRedo:redo"],
      [key("n", { ctrl: true }), "fileNew"],
      [key("o", { ctrl: true }), "fileOpen"],
      [key("s", { ctrl: true }), "fileSave"],
      // Shift is part of the identity, not a modifier the match ignores: Save
      // As writing to the open file without asking is the whole failure mode.
      [key("s", { ctrl: true, shift: true }), "fileSaveAs"],
      [key("b", { ctrl: true }), "toggleDesignTree"],
      [key("y"), "toggleCuts"],
      [key("F1"), "showHelp"],
      [key("?"), "showShortcuts"],
    ];
    for (const [ev, expected] of cases) {
      const cmd = appCommandForEvent(ev);
      expect(
        cmd,
        `nothing bound to ${captionLong({ key: ev.key, ctrl: ev.ctrlKey, shift: ev.shiftKey })}`,
      ).toBeTruthy();
      const { ctx, calls } = recordingContext();
      cmd?.run(ctx);
      expect(calls).toEqual([expected]);
    }
  });

  it("Ctrl+Z undoes and Ctrl+Shift+Z redoes — the distinction the ternary made", () => {
    // The old code said `undoRedo(ev.shiftKey ? "redo" : "undo")` in ONE block.
    // Split into two rows, the Shift distinction has to survive.
    expect(appCommandForEvent(key("z", { ctrl: true }))?.id).toBe("undo");
    expect(appCommandForEvent(key("z", { ctrl: true, shift: true }))?.id).toBe("redo");
  });

  it("are claimed BEFORE the active tool sees the key", () => {
    // Ordering was the easiest thing to lose in the move: every one of these sat
    // above `this.tools.keyDown(ev)`, so a drawing tool cannot swallow Ctrl+S.
    for (const c of APP_COMMANDS) {
      for (const b of c.bindings) {
        const ev = key(b.key, { ctrl: b.ctrl, shift: b.shift });
        expect(chordForEvent(ev, "before-tool")?.kind, `${c.id} must be claimed early`).toBe("app");
        expect(chordForEvent(ev, "after-tool")).toBeNull();
      }
    }
  });

  it("a plain letter that is a tool shortcut is not swallowed", () => {
    // "b" is the Bezier tool, "n" and "o" are plain keys: only the Ctrl-modified
    // forms belong to session commands. (Y alone is one too: the cuts in the drawing.)
    for (const k of ["b", "n", "o", "s", "z"]) {
      expect(appCommandForEvent(key(k))).toBeNull();
    }
  });

  it("dispatch prefers an editing command over a session one", () => {
    // They are disjoint today and the collision guard keeps them so, but the
    // order has to be defined rather than incidental.
    expect(chordForEvent(key("c", { ctrl: true }), "before-tool")?.kind).toBe("edit");
  });

  it("appCommand() throws on a typo rather than returning undefined", () => {
    expect(() => appCommand("file-save")).not.toThrow();
    expect(() => appCommand("file-svae")).toThrow(/unknown app command/);
  });
});

describe("the union", () => {
  it("carries both tables and nothing else", () => {
    const byTable = new Map<string, number>();
    for (const c of allChords()) byTable.set(c.table, (byTable.get(c.table) ?? 0) + 1);
    expect([...byTable.keys()].sort()).toEqual(["app", "edit"]);
    // Eleven chords across ten session commands — redo has two.
    expect(byTable.get("app")).toBe(11);
  });
});
