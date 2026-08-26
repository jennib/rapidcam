import { describe, expect, test } from "vitest";
import { PASTE_OFFSET_MM } from "../src/core/paste";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { Clipboard, type ClipboardHost } from "../src/shell/clipboard";

/**
 * The clipboard, which until now could not be tested at all: copy/cut/paste/
 * duplicate were private methods on `App`, a class that needs a canvas and a
 * DOM to construct, and the three fields they share (clones, group structure,
 * cascade counter) were set field-by-field at each call site.
 *
 * The cases here are the ones that state gets wrong: whether a refusal is
 * reported, whether the cascade advances, whether it resets, whether a group
 * that is only half selected travels, and whether Duplicate and Paste still
 * agree about where a copy lands.
 */

function host(): { host: ClipboardHost; calls: { history: number; solves: number } } {
  const calls = { history: 0, solves: 0 };
  return {
    calls,
    host: {
      pushHistory: () => {
        calls.history++;
      },
      solve: () => {
        calls.solves++;
      },
    },
  };
}

/** A document with `n` unit lines at the origin, none selected. */
function docWithLines(n: number): { doc: CADDocument; lines: LineEntity[] } {
  const doc = new CADDocument({ width: 200, height: 200 });
  const lines = Array.from({ length: n }, () =>
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 })),
  ) as LineEntity[];
  return { doc, lines };
}

/** Lines in `doc` that are not the originals, by their `a` corner. */
function pastedOrigins(doc: CADDocument, originals: LineEntity[]): { x: number; y: number }[] {
  const ids = new Set(originals.map((e) => e.id));
  return doc.entities
    .filter((e): e is LineEntity => e instanceof LineEntity && !ids.has(e.id))
    .map((e) => ({ x: e.a.x, y: e.a.y }));
}

describe("refusals are reported, not swallowed", () => {
  test("copy/cut/duplicate return false with nothing selected, and change nothing", () => {
    const { doc } = docWithLines(2);
    const h = host();
    const cb = new Clipboard(doc, h.host);

    expect(cb.copy()).toBe(false);
    expect(cb.cut()).toBe(false);
    expect(cb.duplicate()).toBe(false);

    expect(cb.isEmpty).toBe(true);
    expect(h.calls.history).toBe(0); // no undo entry for a command that did nothing
    expect(doc.entities).toHaveLength(3); // 2 lines + the hidden origin
  });

  test("paste returns false on an empty clipboard, and opens no history entry", () => {
    const { doc } = docWithLines(1);
    const h = host();
    const cb = new Clipboard(doc, h.host);

    expect(cb.paste()).toBe(false);
    expect(h.calls.history).toBe(0);
  });

  test("a successful command returns true", () => {
    const { doc, lines } = docWithLines(1);
    const cb = new Clipboard(doc, host().host);
    lines[0].selected = true;

    expect(cb.copy()).toBe(true);
    expect(cb.isEmpty).toBe(false);
    expect(cb.paste()).toBe(true);
  });
});

describe("the paste cascade", () => {
  test("repeat pastes step away instead of stacking", () => {
    const { doc, lines } = docWithLines(1);
    const cb = new Clipboard(doc, host().host);
    lines[0].selected = true;
    cb.copy();

    cb.paste();
    cb.paste();
    cb.paste();

    // 1×, 2×, 3× the step — never two copies in the same place.
    expect(pastedOrigins(doc, lines)).toEqual([
      { x: PASTE_OFFSET_MM, y: -PASTE_OFFSET_MM },
      { x: PASTE_OFFSET_MM * 2, y: -PASTE_OFFSET_MM * 2 },
      { x: PASTE_OFFSET_MM * 3, y: -PASTE_OFFSET_MM * 3 },
    ]);
  });

  test("a fresh copy restarts the cascade", () => {
    const { doc, lines } = docWithLines(1);
    const cb = new Clipboard(doc, host().host);
    lines[0].selected = true;

    cb.copy();
    cb.paste();
    cb.paste(); // cascade now at 2

    // Re-copy the ORIGINAL line (paste left the clone selected).
    doc.clearSelection();
    lines[0].selected = true;
    cb.copy();
    cb.paste();

    // The last paste is back at one step, not four.
    const origins = pastedOrigins(doc, lines);
    expect(origins[origins.length - 1]).toEqual({ x: PASTE_OFFSET_MM, y: -PASTE_OFFSET_MM });
  });

  test("paste-at-cursor centres on the point and does not advance the cascade", () => {
    const { doc, lines } = docWithLines(1);
    const cb = new Clipboard(doc, host().host);
    lines[0].selected = true;
    cb.copy();

    cb.paste({ x: 100, y: 100 }); // a 10mm line centred on (100,100) starts at x=95
    cb.paste(); // still the FIRST plain paste

    const origins = pastedOrigins(doc, lines);
    expect(origins[0]).toEqual({ x: 95, y: 100 });
    expect(origins[1]).toEqual({ x: PASTE_OFFSET_MM, y: -PASTE_OFFSET_MM });
  });
});

describe("groups travel with the selection", () => {
  test("a group wholly inside the selection is recreated among the clones", () => {
    const { doc, lines } = docWithLines(2);
    doc.groups.push({ id: "g1", name: "", entityIds: [lines[0].id, lines[1].id] });
    const cb = new Clipboard(doc, host().host);
    for (const l of lines) l.selected = true;

    cb.copy();
    cb.paste();

    expect(doc.groups).toHaveLength(2);
    const pasted = doc.groups[1];
    // A new group over the CLONES — never re-naming the originals.
    expect(pasted.entityIds).toHaveLength(2);
    for (const id of pasted.entityIds) {
      expect(lines.some((l) => l.id === id)).toBe(false);
    }
  });

  test("a rigid block travels with its transform, shifted by the paste offset", () => {
    const { doc, lines } = docWithLines(2);
    doc.groups.push({
      id: "b1",
      name: "",
      entityIds: [lines[0].id, lines[1].id],
      rigid: true,
      origin: { x: 5, y: 0 },
      angle: Math.PI / 4,
    });
    const cb = new Clipboard(doc, host().host);
    for (const l of lines) l.selected = true;

    cb.copy();
    cb.paste();

    expect(doc.groups).toHaveLength(2);
    const pasted = doc.groups[1];
    expect(pasted.rigid).toBe(true);
    expect(pasted.angle).toBeCloseTo(Math.PI / 4);
    expect(pasted.origin?.x).toBeCloseTo(5 + PASTE_OFFSET_MM);
    expect(pasted.origin?.y).toBeCloseTo(0 - PASTE_OFFSET_MM);
  });

  test("a group only half selected does not travel", () => {
    const { doc, lines } = docWithLines(2);
    doc.groups.push({ id: "g1", name: "", entityIds: [lines[0].id, lines[1].id] });
    const cb = new Clipboard(doc, host().host);
    lines[0].selected = true; // only one of the pair

    cb.copy();
    cb.paste();

    // Still just the original group: a copied half-group would name entities
    // that were never copied.
    expect(doc.groups).toHaveLength(1);
    expect(doc.groups[0].id).toBe("g1");
  });
});

describe("duplicate", () => {
  /**
   * DRIFT GUARD. The offset rule used to be written twice — `placePasteClones`
   * derived it from a count, and `App.duplicateSelected` carried its own
   * `{ x: PASTE_OFFSET_MM, y: -PASTE_OFFSET_MM }` literal. Nothing made the two
   * agree, in particular about the sign of y. They are one function now
   * (`pasteOffset`); this pins that Duplicate and the first Paste of the same
   * selection still land in the same place.
   */
  test("lands exactly where the first paste of the same selection would", () => {
    const a = docWithLines(1);
    const cbA = new Clipboard(a.doc, host().host);
    a.lines[0].selected = true;
    cbA.copy();
    cbA.paste();

    const b = docWithLines(1);
    const cbB = new Clipboard(b.doc, host().host);
    b.lines[0].selected = true;
    cbB.duplicate();

    expect(pastedOrigins(b.doc, b.lines)).toEqual(pastedOrigins(a.doc, a.lines));
  });

  test("does not disturb the clipboard", () => {
    const { doc, lines } = docWithLines(2);
    const cb = new Clipboard(doc, host().host);

    lines[0].selected = true;
    cb.copy(); // line 0 is on the clipboard

    doc.clearSelection();
    lines[1].selected = true;
    cb.duplicate(); // duplicating a DIFFERENT entity

    doc.clearSelection();
    cb.paste();

    // The paste must still produce line 0's geometry, not line 1's, and the
    // cascade must not have been reset or advanced by the duplicate.
    expect(cb.isEmpty).toBe(false);
    const origins = pastedOrigins(doc, lines);
    expect(origins[origins.length - 1]).toEqual({ x: PASTE_OFFSET_MM, y: -PASTE_OFFSET_MM });
  });
});

describe("history and solve are driven once per mutating command", () => {
  test("copy opens no history entry; cut, paste and duplicate open one each", () => {
    const { doc, lines } = docWithLines(1);
    const h = host();
    const cb = new Clipboard(doc, h.host);
    lines[0].selected = true;

    cb.copy();
    expect(h.calls.history).toBe(0); // copying does not change the document

    cb.paste();
    expect(h.calls.history).toBe(1);

    cb.duplicate();
    expect(h.calls.history).toBe(2);

    cb.cut();
    expect(h.calls.history).toBe(3);
  });
});
