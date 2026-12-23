// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import {
  CircleEntity,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { bezierNode, nodeKey } from "../src/model/polyBezier";
import { Clipboard } from "../src/shell/clipboard";
import { EDIT_COMMANDS, type CommandContext, command, runCommand } from "../src/shell/commands";
import { serializeDoc } from "../src/io/fileio";

/**
 * A command that changes the document must push history first, or it cannot be
 * undone.
 *
 * Nothing asserted this. Each command's own test checks what it DOES, and a
 * missing `pushHistory` changes nothing about that — the edit lands, the test
 * passes, and the only symptom is Ctrl+Z going somewhere else entirely, which
 * is precisely the kind of thing nobody reports as a bug because it reads as
 * "undo is a bit odd".
 *
 * The sweep found no offenders on the day it was written. It is here for the
 * next command added to the table: a new entry gets the check for free, in the
 * same way the `satisfies Record<Union, true>` constructions elsewhere make a
 * missing case a compile error rather than a silent gap.
 *
 * happy-dom is required, not incidental: four of these open a dialog, and under
 * node they throw `ReferenceError: document is not defined` before reaching the
 * point where they would push.
 *
 * `delete` is the one command whose edit belongs to the host rather than the
 * table — it calls `ctx.deleteSelection`, which `App.deleteSelected` implements
 * and which pushes on each of its branches. The stub below mirrors that, so
 * what this proves for `delete` is only that the command delegates.
 */

function richDoc(): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 });
  const a = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 60 }));
  const b = doc.add(new CircleEntity({ x: 50, y: 35 }, 12));
  const c = doc.add(new LineEntity({ x: 120, y: 10 }, { x: 200, y: 10 }));
  const d = doc.add(
    new PolylineEntity(
      [
        { x: 120, y: 40 },
        { x: 200, y: 40 },
        { x: 200, y: 90 },
      ],
      false,
    ),
  );
  // A pen curve with one smooth knot and one corner selected, so every node-*
  // command has something it applies to — `node-corner` and `node-smooth` are
  // each hidden when every selected knot is already in that state.
  const curve = doc.add(
    new PolyBezierEntity(
      [
        bezierNode("k0", { x: 220, y: 20 }, false),
        bezierNode("k1", { x: 260, y: 60 }, true),
        bezierNode("k2", { x: 290, y: 20 }, false),
      ],
      false,
    ),
  );
  doc.selectedPoints = [
    { entityId: curve.id, key: nodeKey("k1") },
    { entityId: curve.id, key: nodeKey("k0") },
  ];
  doc.groups = [{ id: "g1", name: "blk", entityIds: [c.id], rigid: true }];
  for (const e of [a, b, c, d, curve]) e.selected = true;
  return doc;
}

const text = (doc: CADDocument) => JSON.stringify(serializeDoc(doc, "cmd"));

function ctxFor(doc: CADDocument, rec: { pushes: number }): CommandContext {
  const push = () => {
    rec.pushes++;
  };
  return {
    doc,
    clipboard: new Clipboard(doc, { pushHistory: push, solve: () => {} }),
    pushHistory: push,
    undo: () => {},
    solve: () => {},
    lastSolveConverged: () => true,
    flash: () => {},
    staleCount: () => 0,
    regenerateStalePatterns: () => {},
    // Mirrors App.deleteSelected, which pushes on every branch it takes.
    deleteSelection: () => {
      push();
      doc.entities = doc.entities.filter((e) => !e.selected);
    },
    fitView: () => {},
    fitSelection: () => {},
    cutPart: () => {},
    previewSink: () => {},
  } as CommandContext;
}

interface Outcome {
  id: string;
  changed: boolean;
  pushed: boolean;
}

function sweep(): { ran: Outcome[]; skipped: string[] } {
  const ran: Outcome[] = [];
  const skipped: string[] = [];
  for (const cmd of EDIT_COMMANDS) {
    const doc = richDoc();
    const rec = { pushes: 0 };
    const ctx = ctxFor(doc, rec);
    // Paste needs something on the clipboard, and the clipboard is per-context.
    if (cmd.id === "paste") runCommand(command("copy"), ctx);
    rec.pushes = 0;

    if ((cmd.visible && !cmd.visible(ctx)) || (cmd.enabled && !cmd.enabled(ctx))) {
      skipped.push(cmd.id);
      continue;
    }
    const before = text(doc);
    runCommand(cmd, ctx);
    ran.push({ id: cmd.id, changed: text(doc) !== before, pushed: rec.pushes > 0 });
  }
  return { ran, skipped };
}

describe("every command that edits the document is undoable", () => {
  it("no command changes the document without pushing history", () => {
    const { ran } = sweep();
    const offenders = ran.filter((o) => o.changed && !o.pushed).map((o) => o.id);
    expect(
      offenders,
      `these edited the document but pushed no history, so Ctrl+Z cannot reach them: ${offenders.join(", ")}`,
    ).toEqual([]);
  });

  it("the sweep actually reaches commands that edit, and cannot silently shrink", () => {
    // The control. Every assertion above is negative, and a fixture that
    // stopped satisfying any command's `visible` predicate would skip the lot
    // and report a clean sweep of nothing. Both halves matter: commands RUN,
    // and commands that actually changed something.
    const { ran, skipped } = sweep();
    expect(
      ran.length,
      `only ${ran.length} commands ran; skipped: ${skipped.join(", ")}`,
    ).toBeGreaterThanOrEqual(17);
    expect(ran.filter((o) => o.changed).length).toBeGreaterThanOrEqual(15);
  });

  it("names what the fixture cannot reach, rather than leaving it implied", () => {
    // Not a pass/fail so much as a written-down inventory. `node-insert` needs a
    // pointer position on a curve, `insert-block` a saved definition,
    // `regenerate-patterns` a stale pattern, `trace-image` an imported image —
    // and `make-block` refuses because the fixture's selection already overlaps
    // the block it contains, which is the same fixture choice that makes
    // edit-block / remove-from-block / explode-block reachable. Listing them
    // keeps "the sweep is clean" from being read as "every command is covered".
    // `select-part` and `cut-part` need a pointer on a part; neither edits.
    const { skipped } = sweep();
    expect(skipped.sort()).toEqual(
      [
        "cut-part",
        "insert-block",
        "make-block",
        "node-insert",
        "regenerate-patterns",
        "select-part",
        "trace-image",
      ].sort(),
    );
  });
});
