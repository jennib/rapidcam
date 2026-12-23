import { describe, expect, test } from "vitest";
import { rotateBlock } from "../src/core/transform";
import { validateBlockTree } from "../src/model/blockTree";
import { CADDocument } from "../src/model/document";
import { ArcEntity, LineEntity } from "../src/model/entities";
import { Clipboard } from "../src/shell/clipboard";
import {
  CONTEXT_MENU_LAYOUT,
  type CommandContext,
  captionLong,
  captionShort,
  command,
  commandForEvent,
  EDIT_COMMANDS,
  EDIT_MENU_LAYOUT,
  keyboardOnlyCommands,
  labelFor,
  matchesBinding,
  primaryBinding,
  resolveLayout,
  runCommand,
  SEP,
} from "../src/shell/commands";

/**
 * The command table — the one description of the editing commands that the Edit
 * menu, the context menu and the keyboard all render.
 *
 * The cases below are the drift the table exists to prevent: a layout naming a
 * command that is not there, a command in the table that no surface offers by
 * accident, a caption that disagrees with its binding, and a command that is
 * unavailable in one place and a silent no-op in another.
 */

function ctxFor(doc: CADDocument, over: Partial<CommandContext> = {}): CommandContext {
  return {
    doc,
    clipboard: new Clipboard(doc, { pushHistory: () => {}, solve: () => {} }),
    pushHistory: () => {},
    undo: () => {},
    solve: () => {},
    lastSolveConverged: () => true,
    flash: () => {},
    staleCount: () => 0,
    regenerateStalePatterns: () => {},
    deleteSelection: () => {},
    fitView: () => {},
    fitSelection: () => {},
    cutPart: () => {},
    previewSink: () => {},
    ...over,
  };
}

const emptyDoc = (): CADDocument => new CADDocument({ width: 200, height: 200 });

function docWithSelection(n: number): CADDocument {
  const doc = emptyDoc();
  for (let i = 0; i < n; i++) {
    const e = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    e.selected = true;
  }
  return doc;
}

/** A KeyboardEvent-shaped object; happy-dom is not needed for the matcher. */
function key(k: string, mods: { ctrl?: boolean; shift?: boolean; meta?: boolean } = {}) {
  return {
    key: k,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    shiftKey: !!mods.shift,
  } as KeyboardEvent;
}

describe("the layouts and the table agree", () => {
  test("every id in a layout names a real command", () => {
    for (const entry of [...EDIT_MENU_LAYOUT, ...CONTEXT_MENU_LAYOUT]) {
      if (entry === SEP) continue;
      expect(() => command(entry)).not.toThrow();
    }
  });

  test("every command is offered by at least one surface", () => {
    expect(
      keyboardOnlyCommands()
        .map((c) => c.id)
        .sort(),
    ).toEqual([]);
  });

  /**
   * The Edit menu's rows are pinned in editCommandSurfaces.test.ts; the context
   * menu's were not. The existing guards above cover a layout naming a command
   * that does not exist, and a command reachable from NEITHER menu — but a
   * command present in the Edit menu and missing from this one satisfies both
   * while quietly disappearing from the right-click menu. That is the copy this
   * repo keeps drifting, so pin its contents and order too.
   *
   * Layout only, deliberately: the context menu is assembled inside App
   * (onContextMenu), so there is no rendering seam to drive here the way
   * openEditMenu() drives the Edit menu.
   */
  test("the context menu offers exactly these commands, in this order", () => {
    const resolved = resolveLayout(CONTEXT_MENU_LAYOUT, ctxFor(emptyDoc()), false);
    expect(resolved.filter((e) => e !== SEP).map((c) => c.id)).toEqual([
      "copy",
      "cut",
      "duplicate",
      "paste",
      "delete",
      "join",
      "explode",
      "reverse",
      "boolean-union",
      "boolean-subtract",
      "boolean-intersect",
      "make-block",
      "edit-block",
      "remove-from-block",
      "explode-block",
      "save-block",
      "insert-block",
      "trace-image",
      "toggle-construction",
      "select-part",
      "cut-part",
      "node-insert",
      "node-delete",
      "node-corner",
      "node-smooth",
      "node-symmetric",
      "center-h",
      "center-v",
      "center-both",
      "center-on-stock",
      "fit-to-stock",
      "linear-pattern",
      "circular-pattern",
      "hex-pattern",
      "regenerate-patterns",
      "fit-view",
      "zoom-selection",
    ]);
  });

  test("no command id appears twice in one layout", () => {
    for (const layout of [EDIT_MENU_LAYOUT, CONTEXT_MENU_LAYOUT]) {
      const ids = layout.filter((e) => e !== SEP);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  // "no two commands share a binding" MOVED to test/chordCoverage.test.ts, which
  // asks it across BOTH tables. Keeping an EDIT_COMMANDS-only copy here would be
  // a weaker duplicate of a guard that already covers it — and the collisions
  // worth catching are precisely the cross-table ones a narrower check misses.
});

describe("captions are rendered from the binding, never typed", () => {
  test("the two renderings are two views of one fact", () => {
    const explode = primaryBinding(command("explode"))!;
    expect(captionShort(explode)).toBe("Ctrl+Shift+J");
    expect(captionLong(explode)).toBe("Ctrl+Shift+J");

    const del = primaryBinding(command("delete"))!;
    expect(captionShort(del)).toBe("Del");
    expect(captionLong(del)).toBe("Delete");

    expect(captionShort(primaryBinding(command("toggle-construction")))).toBe("X");
    expect(captionShort(undefined)).toBe("");
  });

  test("every caption is derivable — none is a free-text string", () => {
    for (const c of EDIT_COMMANDS) {
      for (const b of c.bindings ?? []) {
        expect(captionShort(b)).not.toBe("");
        expect(captionLong(b)).not.toBe("");
      }
    }
  });
});

describe("key matching", () => {
  test("Ctrl and Cmd are interchangeable", () => {
    const copy = primaryBinding(command("copy"))!;
    expect(matchesBinding(key("c", { ctrl: true }), copy)).toBe(true);
    expect(matchesBinding(key("c", { meta: true }), copy)).toBe(true);
    expect(matchesBinding(key("c"), copy)).toBe(false);
  });

  test("a shifted binding does not fire unshifted, and vice versa", () => {
    expect(commandForEvent(key("j", { ctrl: true }), "before-tool")?.id).toBe("join");
    expect(commandForEvent(key("j", { ctrl: true, shift: true }), "before-tool")?.id).toBe(
      "explode",
    );
  });

  /**
   * Ctrl+Shift+P used to be compared against a literal "P". With Caps Lock on,
   * Shift+p reports `key: "p"`, so Regenerate Patterns silently did nothing —
   * the modifier flags already say Shift was held, and the letter must not
   * carry that a second time.
   */
  test("Caps Lock does not break a shifted binding", () => {
    expect(commandForEvent(key("P", { ctrl: true, shift: true }), "before-tool")?.id).toBe(
      "regenerate-patterns",
    );
    expect(commandForEvent(key("p", { ctrl: true, shift: true }), "before-tool")?.id).toBe(
      "regenerate-patterns",
    );
  });

  test("Delete is offered only after the active tool has had the key", () => {
    // A drawing tool uses Delete/Backspace to drop its last point; deleting the
    // selection must not pre-empt that.
    expect(commandForEvent(key("Delete"), "before-tool")).toBeNull();
    expect(commandForEvent(key("Delete"), "after-tool")?.id).toBe("delete");
  });

  test("a plain letter that is a tool shortcut is not swallowed", () => {
    // "v" is the Select tool, "p" the Polyline tool: neither may be captured by
    // the Ctrl-modified paste / regenerate bindings.
    for (const k of ["v", "p", "c", "d", "a", "g", "j"]) {
      expect(commandForEvent(key(k), "before-tool")).toBeNull();
      expect(commandForEvent(key(k), "after-tool")).toBeNull();
    }
  });
});

describe("visibility and enablement are different questions", () => {
  test("a context menu over empty space is not a column of greyed rows", () => {
    const ctx = ctxFor(emptyDoc());
    const ids = resolveLayout(CONTEXT_MENU_LAYOUT, ctx)
      .filter((e) => e !== SEP)
      .map((c) => c.id);
    // Paste stays (greyed — its availability is about the clipboard, not the
    // selection) and Fit View always applies. Everything else is hidden.
    expect(ids).toEqual(["paste", "fit-view"]);
  });

  test("Join is hidden with nothing selected but greyed with one thing selected", () => {
    const hidden = resolveLayout(CONTEXT_MENU_LAYOUT, ctxFor(emptyDoc()));
    expect(hidden.some((e) => e !== SEP && e.id === "join")).toBe(false);

    const one = ctxFor(docWithSelection(1));
    const shown = resolveLayout(CONTEXT_MENU_LAYOUT, one);
    const join = shown.find((e) => e !== SEP && e.id === "join");
    expect(join).toBeDefined();
    expect(command("join").enabled?.(one)).toBe(false); // present, but greyed

    const two = ctxFor(docWithSelection(2));
    expect(command("join").enabled?.(two)).toBe(true);
  });

  test("block commands surface only when their precondition holds", () => {
    const one = ctxFor(docWithSelection(1));
    expect(command("make-block").visible?.(one)).toBe(true);
    expect(command("make-block").enabled?.(one)).toBe(false);

    const two = ctxFor(docWithSelection(2));
    expect(command("make-block").visible?.(two)).toBe(true);
    expect(command("make-block").enabled?.(two)).toBe(true);
    expect(command("explode-block").visible?.(two)).toBe(false);

    const blocked = ctxFor(docWithSelection(2));
    blocked.doc.groups.push({
      id: "b1",
      name: "",
      entityIds: blocked.doc.selected.map((e) => e.id),
      rigid: true,
      origin: { x: 0, y: 0 },
      angle: 0,
    });
    expect(command("make-block").enabled?.(blocked)).toBe(false);
    expect(command("explode-block").visible?.(blocked)).toBe(true);
    expect(command("explode-block").enabled?.(blocked)).toBe(true);
  });

  test("separators collapse rather than stranding a rule at the edge", () => {
    const resolved = resolveLayout(CONTEXT_MENU_LAYOUT, ctxFor(emptyDoc()));
    expect(resolved[0]).not.toBe(SEP);
    expect(resolved[resolved.length - 1]).not.toBe(SEP);
    for (let i = 1; i < resolved.length; i++) {
      expect(resolved[i] === SEP && resolved[i - 1] === SEP).toBe(false);
    }
  });

  test("the Edit menu shows its full contents whatever is selected", () => {
    const empty = resolveLayout(EDIT_MENU_LAYOUT, ctxFor(emptyDoc()), false);
    const selected = resolveLayout(EDIT_MENU_LAYOUT, ctxFor(docWithSelection(2)), false);
    expect(empty.length).toBe(selected.length);
  });
});

describe("runCommand", () => {
  test("an unavailable command says why instead of doing nothing", () => {
    const said: string[] = [];
    const ctx = ctxFor(emptyDoc(), { flash: (m) => said.push(m) });

    runCommand(command("paste"), ctx);
    runCommand(command("copy"), ctx);

    expect(said).toEqual([
      "Nothing to paste — copy or cut something first",
      "Select something to copy",
    ]);
  });

  test("Join keeps its own specific refusals rather than a generic one", () => {
    // joinSelected tells three failure modes apart; `enabled` only greys the
    // menu row. Even with refusals reported, a 2-entity selection that cannot
    // be joined must get the geometric message, not "select at least two".
    //
    // The two lines are far apart on purpose: `docWithSelection` stacks
    // identical segments, and those join perfectly well — the first version of
    // this test asserted a refusal that never came.
    const doc = emptyDoc();
    for (const [a, b] of [
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      [
        { x: 50, y: 0 },
        { x: 60, y: 0 },
      ],
    ]) {
      doc.add(new LineEntity(a, b)).selected = true;
    }
    const said: string[] = [];
    runCommand(command("join"), ctxFor(doc, { flash: (m) => said.push(m) }));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/ends don't meet|Only lines/);
  });

  test("Make Block refuses a degenerate one-entity selection", () => {
    const doc = docWithSelection(1);
    const before = doc.groups.length;
    runCommand(command("make-block"), ctxFor(doc));
    expect(doc.groups).toHaveLength(before);
  });

  test("Make Block refuses a selection that is already a block", () => {
    const doc = docWithSelection(2);
    doc.groups.push({
      id: "b1",
      name: "",
      entityIds: doc.selected.map((e) => e.id),
      rigid: true,
      origin: { x: 0, y: 0 },
      angle: 0,
    });
    runCommand(command("make-block"), ctxFor(doc));
    expect(doc.groups).toHaveLength(1);
  });

  // Make Block used to be refused outright while any block was being edited.
  // Nesting is the point of Phase 3, and grouping members of the block you are
  // inside is how a child block is built (plan §14.6), so the refusal was
  // narrowed rather than dropped. The invariant it was really protecting is
  // DISJOINTNESS: no entity may end up in two groups.
  test("Make Block inside an edited block nests, and members leave the parent", () => {
    const doc = docWithSelection(3);
    const ids = doc.selected.map((e) => e.id);
    doc.groups.push({
      id: "b1",
      name: "",
      entityIds: [...ids],
      rigid: false, // a block mid-edit is temporarily non-rigid
      origin: { x: 0, y: 0 },
      angle: 0,
    });
    doc.editingBlockPath = ["b1"];
    // Select two of the three members and nest them.
    for (const e of doc.entities) e.selected = ids.slice(0, 2).includes(e.id);

    expect(command("make-block").enabled?.(ctxFor(doc))).toBe(true);
    runCommand(command("make-block"), ctxFor(doc));

    expect(doc.groups).toHaveLength(2);
    const child = doc.groups.find((g) => g.id !== "b1")!;
    expect(child.parentGroupId).toBe("b1");
    expect(child.entityIds).toEqual(ids.slice(0, 2));
    // The parent keeps only what was not nested - the two lists are disjoint.
    expect(doc.groups.find((g) => g.id === "b1")!.entityIds).toEqual([ids[2]]);
    expect(validateBlockTree(doc)).toEqual([]);
  });

  test("refusing a feature's geometry names the feature, not a phantom block", () => {
    const doc = docWithSelection(2);
    doc.groups.push({
      id: "grp-feat",
      name: "Spur Gear",
      entityIds: doc.selected.map((e) => e.id),
    });
    doc.features.push({
      id: "f1",
      generatorId: "spur-gear",
      params: {},
      groupId: "grp-feat",
    });

    expect(command("make-block").enabled?.(ctxFor(doc))).toBe(false);
    // "Selection is already part of another block" is FALSE here — there is no
    // block, and the user is looking at a gear. A refusal whose reason does not
    // match the screen is the modify-tool defect class this repo has been
    // through once already.
    const why = command("make-block").why?.(ctxFor(doc)) ?? "";
    expect(why).toContain("Spur Gear");
    expect(why).not.toContain("another block");
    // ...and it says what to do instead, rather than only saying no.
    expect(why).toMatch(/ungroup/i);
  });

  test("Make Block refuses geometry inside a block that is not open", () => {
    const doc = docWithSelection(2);
    doc.groups.push({
      id: "b1",
      name: "",
      entityIds: doc.selected.map((e) => e.id),
      rigid: false, // non-rigid, but nobody is editing it
      origin: { x: 0, y: 0 },
      angle: 0,
    });
    expect(command("make-block").enabled?.(ctxFor(doc))).toBe(false);
    runCommand(command("make-block"), ctxFor(doc));
    expect(doc.groups).toHaveLength(1);
  });

  test("Make Block freezes the selection into a rigid block", () => {
    const doc = docWithSelection(2);
    runCommand(command("make-block"), ctxFor(doc));
    expect(doc.groups).toHaveLength(1);
    expect(doc.groups[0].rigid).toBe(true);
    expect(doc.groups[0].angle).toBe(0);
    expect(doc.groups[0].origin).toBeDefined();
  });

  test("Explode Block drops a generator feature tracked by the block", () => {
    const doc = docWithSelection(2);
    doc.groups.push({
      id: "b1",
      name: "",
      entityIds: doc.selected.map((e) => e.id),
      rigid: true,
      origin: { x: 0, y: 0 },
      angle: 0,
    });
    doc.features.push({ id: "f1", generatorId: "box", params: {}, groupId: "b1" });

    runCommand(command("explode-block"), ctxFor(doc));

    expect(doc.groups).toHaveLength(0);
    expect(doc.features).toHaveLength(0);
  });

  test("Edit Block unfreezes and Finish Block re-freezes", () => {
    const doc = docWithSelection(2);
    runCommand(command("make-block"), ctxFor(doc));
    const blk = doc.groups[0];
    expect(blk.rigid).toBe(true);

    runCommand(command("edit-block"), ctxFor(doc));
    expect(blk.rigid).toBe(false);
    expect(doc.editingBlock).toBe(blk.id);

    runCommand(command("edit-block"), ctxFor(doc));
    expect(blk.rigid).toBe(true);
    expect(blk.angle).toBe(0);
    expect(blk.origin).toBeDefined();
    expect(doc.editingBlock).toBeNull();
  });

  test("Finish Block keeps a block's rotation", () => {
    const doc = docWithSelection(2);
    runCommand(command("make-block"), ctxFor(doc));
    const blk = doc.groups[0];
    rotateBlock(blk, doc, blk.origin!.x, blk.origin!.y, Math.PI / 3);

    runCommand(command("edit-block"), ctxFor(doc)); // unfreeze
    runCommand(command("edit-block"), ctxFor(doc)); // finish

    expect(blk.rigid).toBe(true);
    expect(blk.angle).toBeCloseTo(Math.PI / 3, 6);
  });

  test("rotating all members during edit accumulates into the block's angle", () => {
    const doc = docWithSelection(2);
    runCommand(command("make-block"), ctxFor(doc));
    const blk = doc.groups[0];
    rotateBlock(blk, doc, blk.origin!.x, blk.origin!.y, Math.PI / 2); // 90°

    runCommand(command("edit-block"), ctxFor(doc)); // unfreeze
    // The rotate tool now routes a full-member rotation through rotateBlock, so
    // the edit-session angle stays consistent.
    rotateBlock(blk, doc, blk.origin!.x, blk.origin!.y, Math.PI / 4); // +45°

    runCommand(command("edit-block"), ctxFor(doc)); // finish
    expect(blk.angle).toBeCloseTo((3 * Math.PI) / 4, 6);
  });

  test("an available command runs and says nothing", () => {
    const doc = docWithSelection(1);
    const said: string[] = [];
    const ctx = ctxFor(doc, { flash: (m) => said.push(m) });

    runCommand(command("copy"), ctx);

    expect(said).toEqual([]);
    expect(ctx.clipboard.isEmpty).toBe(false);
  });

  test("every command that can refuse explains itself", () => {
    // A `why` that is missing falls back to a generic sentence; a command with
    // an `enabled` predicate should say something better than that.
    for (const c of EDIT_COMMANDS) {
      if (!c.enabled) continue;
      expect(c.why, `${c.id} can be unavailable but does not say why`).toBeDefined();
    }
  });
});

describe("labels", () => {
  test("a top-level menu gets the unambiguous label where one is declared", () => {
    const ctx = ctxFor(docWithSelection(1));
    expect(labelFor(command("delete"), ctx, "edit-menu")).toBe("Delete Selected");
    expect(labelFor(command("delete"), ctx, "context-menu")).toBe("Delete");
  });

  test("Make Construction / Make Normal reflects what is selected", () => {
    const doc = docWithSelection(1);
    const ctx = ctxFor(doc);
    expect(labelFor(command("toggle-construction"), ctx)).toBe("Make Construction");

    doc.selected[0].isConstruction = true;
    expect(labelFor(command("toggle-construction"), ctx)).toBe("Make Normal");
  });
});

describe("Reverse says why an arc did not turn round", () => {
  const messages = (withLine: boolean): string[] => {
    const doc = docWithSelection(withLine ? 1 : 0);
    doc.add(new ArcEntity({ x: 50, y: 50 }, 20, 0, Math.PI / 2)).selected = true;
    const said: string[] = [];
    const ctx = ctxFor(doc, { flash: (m) => said.push(m) });
    const reverse = command("reverse");
    // Hidden or greyed, the row could never explain itself.
    expect(reverse.visible?.(ctx)).toBe(true);
    expect(reverse.enabled?.(ctx)).toBe(true);
    runCommand(reverse, ctx);
    return said;
  };

  test("an arc on its own", () => {
    expect(messages(false)).toEqual([
      "Arcs always run counter-clockwise, so they can't be reversed.",
    ]);
  });

  test("an arc selected with a line", () => {
    expect(messages(true)).toEqual([
      "Reversed 1 object. Arcs always run counter-clockwise, so they were left as they are.",
    ]);
  });
});
