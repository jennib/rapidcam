import { describe, expect, test } from "vitest";
import { rotateBlock, scaleBlock, translateBlock } from "../src/core/transform";
import { makeDimension } from "../src/model/dimensions";
import {
  blockChain,
  blockSubtreeEntityIds,
  dofRootOf,
  repairBlockTree,
  selectionBlockOf,
  validateBlockTree,
  wouldCycle,
} from "../src/model/blockTree";
import {
  captureBlockTree,
  enterBlockEdit,
  exitBlockEdit,
  finishBlockEdit,
  frozenBlockFields,
  insertLinkedBlock,
  materializeDefinitionTree,
  type BlockDef,
} from "../src/model/blockLibrary";
import {
  blockRefPoint,
  CADDocument,
  entityToSnapshot,
  ORIGIN_ENTITY_ID,
} from "../src/model/document";
import { COUNTER_ID_RE, nextId } from "../src/model/ids";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";
import { type CommandContext, command, runCommand } from "../src/shell/commands";
import { Clipboard } from "../src/shell/clipboard";
import { serializeDoc } from "../src/io/fileio";

/**
 * Phase 3 — a block containing a block (plan §14).
 *
 * The model in one line: nesting is a PARENT POINTER on the child, members stay
 * in world coordinates at every depth, and the three transform DOFs belong to
 * the outermost *frozen* ancestor — so a nested block contributes no variables
 * at all. That last rule is what this file mostly exists to hold down: before
 * it, a file carrying overlapping membership converged and rigidity held, while
 * every nested block quietly added three degrees of freedom that did not exist.
 */

/**
 * Outer block "Fixture" holding one line directly plus inner block "Holes"
 * holding one circle.
 *
 *   outer.origin (5,5), angle 0   ->  line (0,0)-(10,0)
 *   inner.origin (20,20), angle 0 ->  circle centre (20,20) r 3
 */
function nestedDoc(): {
  doc: CADDocument;
  line: LineEntity;
  circle: CircleEntity;
} {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
  const circle = doc.add(new CircleEntity({ x: 20, y: 20 }, 3));
  doc.groups.push({
    id: "outer",
    name: "Fixture",
    entityIds: [line.id],
    rigid: true,
    origin: { x: 5, y: 5 },
    angle: 0,
  });
  doc.groups.push({
    id: "inner",
    name: "Holes",
    entityIds: [circle.id],
    parentGroupId: "outer",
    rigid: true,
    origin: { x: 20, y: 20 },
    angle: 0,
  });
  return { doc, line, circle };
}

const group = (doc: CADDocument, id: string) => doc.groups.find((g) => g.id === id)!;

function ctxFor(doc: CADDocument): CommandContext {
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
  };
}

describe("block tree", () => {
  test("the chain runs outermost-first and the subtree covers every depth", () => {
    const { doc, line, circle } = nestedDoc();
    expect(blockChain(doc, group(doc, "inner")).map((g) => g.id)).toEqual(["outer", "inner"]);
    expect(blockChain(doc, group(doc, "outer")).map((g) => g.id)).toEqual(["outer"]);
    // The outer block "as a whole" includes the inner block's geometry; its own
    // `entityIds` is only what it owns directly.
    expect(group(doc, "outer").entityIds).toEqual([line.id]);
    expect(blockSubtreeEntityIds(doc, group(doc, "outer")).sort()).toEqual(
      [line.id, circle.id].sort(),
    );
  });

  test("the DOFs belong to the outermost FROZEN ancestor", () => {
    const { doc } = nestedDoc();
    const outer = group(doc, "outer");
    const inner = group(doc, "inner");
    // Both rigid: the outer block moves everything.
    expect(dofRootOf(doc, inner)).toBe(outer);
    expect(dofRootOf(doc, outer)).toBe(outer);

    // Editing the outer block unfreezes it, so the inner block becomes its own
    // rigid body and moves as a unit INSIDE the edit. This is the whole reason
    // the rule is "outermost frozen" rather than "outermost".
    enterBlockEdit(doc, "outer");
    expect(dofRootOf(doc, inner)).toBe(inner);
    expect(dofRootOf(doc, outer)).toBeNull();
  });

  test("a click selects the outermost block that is not open for editing", () => {
    const { doc, circle } = nestedDoc();
    const inner = group(doc, "inner");
    // From outside, clicking the inner circle picks the whole outer block.
    expect(selectionBlockOf(doc, inner, [])?.id).toBe("outer");
    expect(doc.selectionGroupOf(circle.id)?.id).toBe("outer");
    // Inside the outer block, the same click picks the inner block.
    enterBlockEdit(doc, "outer");
    expect(doc.selectionGroupOf(circle.id)?.id).toBe("inner");
    // Inside the inner block, it picks nothing as a unit — you are at that level.
    enterBlockEdit(doc, "inner");
    expect(doc.selectionGroupOf(circle.id)).toBeNull();
  });
});

describe("block-tree invariants", () => {
  test("a well-formed nested document reports nothing", () => {
    expect(validateBlockTree(nestedDoc().doc)).toEqual([]);
  });

  test("an entity in two groups is reported, and repaired to the INNERMOST owner", () => {
    const { doc, circle } = nestedDoc();
    // Exactly the file an assistant writes when asked for "a block inside a
    // block": the inner block's members listed in the outer block as well.
    group(doc, "outer").entityIds.push(circle.id);

    const problems = validateBlockTree(doc);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(circle.id);

    // The child keeps it: the ancestor listing it too is the mistake, and
    // stripping the child instead would delete the nesting being repaired.
    expect(repairBlockTree(doc)).toHaveLength(1);
    expect(group(doc, "outer").entityIds).not.toContain(circle.id);
    expect(group(doc, "inner").entityIds).toEqual([circle.id]);
    expect(validateBlockTree(doc)).toEqual([]);
  });

  test("a parent cycle is reported and repaired, and never hangs a walk", () => {
    const { doc } = nestedDoc();
    group(doc, "outer").parentGroupId = "inner";
    expect(validateBlockTree(doc).join(" ")).toContain("cycle");
    // The walk must terminate on the broken document, not just after the repair.
    expect(blockChain(doc, group(doc, "inner")).length).toBeLessThanOrEqual(2);
    repairBlockTree(doc);
    expect(validateBlockTree(doc)).toEqual([]);
  });

  test("a parentGroupId naming nothing detaches the block to top level", () => {
    const { doc } = nestedDoc();
    group(doc, "inner").parentGroupId = "ghost";
    expect(validateBlockTree(doc).join(" ")).toContain("does not exist");
    repairBlockTree(doc);
    expect(group(doc, "inner").parentGroupId).toBeUndefined();
  });

  test("a definition containing itself is reported, repaired and refused up front", () => {
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    doc.blockDefinitions.push(
      {
        id: "d1",
        name: "A",
        entities: [],
        children: [{ definitionId: "d2", origin: { x: 0, y: 0 }, angle: 0 }],
      },
      {
        id: "d2",
        name: "B",
        entities: [],
        children: [{ definitionId: "d1", origin: { x: 0, y: 0 }, angle: 0 }],
      },
    );
    expect(validateBlockTree(doc).join(" ")).toContain("contains itself");
    // The same question asked before an insert, which is where AutoCAD refuses.
    expect(wouldCycle(doc, "d1", "d2")).toBe(true);
    expect(wouldCycle(doc, "d1", "d1")).toBe(true);
    repairBlockTree(doc);
    expect(validateBlockTree(doc)).toEqual([]);
  });

  test("a malformed tree is repaired when the document is restored", () => {
    const { doc, circle } = nestedDoc();
    const snap = doc.snapshot();
    // Corrupt the SNAPSHOT, the way a hand-written or AI-written file arrives.
    (snap.groups as { id: string; entityIds: string[] }[])
      .find((g) => g.id === "outer")!
      .entityIds.push(circle.id);

    const fresh = new CADDocument({ width: 300, height: 200 }, "mm");
    fresh.restore(snap);
    expect(fresh.blockTreeRepairs).toHaveLength(1);
    expect(validateBlockTree(fresh)).toEqual([]);
  });
});

describe("nested blocks in the solver", () => {
  /** Pull the outer block sideways with a dimension from the WCS origin. */
  function withDrivingDimension(doc: CADDocument, ent: LineEntity, value: number): void {
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: ORIGIN_ENTITY_ID, key: "p" },
          { entityId: ent.id, key: "a" },
        ],
        value,
        offset: 0,
        driving: true,
      }),
    );
  }

  test("a nested block adds NO variables — the phantom DOFs cannot arise", () => {
    const { doc, line } = nestedDoc();
    withDrivingDimension(doc, line, 40);
    const nested = solve(doc);

    // The same geometry as ONE block: identical variable count is the point.
    // Three transform variables, not six — a nested block must contribute none.
    const flat = nestedDoc();
    flat.doc.groups = flat.doc.groups.filter((g) => g.id === "outer");
    flat.doc.groups[0].entityIds = [flat.line.id, flat.circle.id];
    withDrivingDimension(flat.doc, flat.line, 40);
    const oneBlock = solve(flat.doc);

    expect(nested.variables).toBe(3);
    expect(nested.variables).toBe(oneBlock.variables);
    expect(nested.converged).toBe(true);
  });

  test("a nested block solves IDENTICALLY to the same geometry as one flat block", () => {
    const nested = nestedDoc();
    withDrivingDimension(nested.doc, nested.line, 40);
    const nestedRes = solve(nested.doc);

    // The same three entities in ONE block: one rigid body either way, so every
    // number must agree. This is the sharpest statement of the model — it does
    // not depend on which solution the solver picks for an under-constrained
    // block, only on the two being the same rigid body.
    const flat = nestedDoc();
    flat.doc.groups = flat.doc.groups.filter((g) => g.id === "outer");
    flat.doc.groups[0].entityIds = [flat.line.id, flat.circle.id];
    withDrivingDimension(flat.doc, flat.line, 40);
    const flatRes = solve(flat.doc);

    expect(nestedRes.converged).toBe(true);
    expect(nestedRes).toEqual(flatRes);
    expect(nested.line.a).toEqual(flat.line.a);
    expect(nested.line.b).toEqual(flat.line.b);
    expect(nested.circle.center).toEqual(flat.circle.center);
    expect(group(nested.doc, "outer").angle).toEqual(flat.doc.groups[0].angle);
  });

  test("rigidity holds across the nesting boundary, and the child transform tracks", () => {
    const { doc, line, circle } = nestedDoc();
    const inner = group(doc, "inner");
    const before = { ...circle.center };
    const span = Math.hypot(circle.center.x - line.a.x, circle.center.y - line.a.y);
    withDrivingDimension(doc, line, 40);
    expect(solve(doc).converged).toBe(true);

    // Parent geometry to child geometry: the distance across the boundary is
    // preserved to machine precision, which is what "one rigid body" means.
    expect(Math.hypot(circle.center.x - line.a.x, circle.center.y - line.a.y)).toBeCloseTo(span, 9);
    expect(circle.center.x).not.toBeCloseTo(before.x, 3);
    // The child's STORED transform travelled with it. It is a referable anchor
    // (Phase 2c), so leaving it behind would strand every dimension and snap
    // point that names the nested block.
    expect(inner.origin!.x).toBeCloseTo(circle.center.x, 9);
    expect(inner.origin!.y).toBeCloseTo(circle.center.y, 9);
    expect(inner.angle).toBeCloseTo(group(doc, "outer").angle!, 9);
  });

  test("a nested block rotates about its parent, keeping its own angle in step", () => {
    const { doc, circle } = nestedDoc();
    const outer = group(doc, "outer");
    const inner = group(doc, "inner");
    rotateBlock(outer, doc, 5, 5, Math.PI / 2);

    // origin (20,20) about (5,5) by +90° -> (5 - 15, 5 + 15) = (-10, 20)
    expect(inner.origin!.x).toBeCloseTo(-10, 6);
    expect(inner.origin!.y).toBeCloseTo(20, 6);
    expect(inner.angle).toBeCloseTo(Math.PI / 2, 6);
    expect(circle.center.x).toBeCloseTo(-10, 6);
    expect(circle.center.y).toBeCloseTo(20, 6);
  });

  test("translating a parent moves its child's stored origin by the same delta", () => {
    const { doc, circle } = nestedDoc();
    translateBlock(group(doc, "outer"), doc, { x: 7, y: -3 });
    expect(group(doc, "inner").origin).toEqual({ x: 27, y: 17 });
    expect(circle.center).toEqual({ x: 27, y: 17 });
  });
});

describe("nested blocks and the commands", () => {
  test("Explode goes down ONE level and reveals the child block", () => {
    const { doc, line, circle } = nestedDoc();
    for (const e of doc.entities) e.selected = e.id === line.id || e.id === circle.id;
    runCommand(command("explode-block"), ctxFor(doc));

    // AutoCAD's rule: the outer record is gone, its direct geometry is loose,
    // and the child is still a BLOCK — now top level, not flattened.
    expect(doc.groups.map((g) => g.id)).toEqual(["inner"]);
    const inner = group(doc, "inner");
    expect(inner.parentGroupId).toBeUndefined();
    expect(inner.rigid).toBe(true);
    expect(doc.groupOf(line.id)).toBeNull();
    expect(validateBlockTree(doc)).toEqual([]);
  });

  test("a container block holding only child blocks survives pruning", () => {
    const { doc, line } = nestedDoc();
    // The outer block's own geometry goes; it still contains the inner block.
    doc.batchRemove([line.id]);
    expect(group(doc, "outer")).toBeDefined();
    expect(group(doc, "outer").entityIds).toEqual([]);
    expect(group(doc, "inner").parentGroupId).toBe("outer");
    expect(validateBlockTree(doc)).toEqual([]);
  });

  test("emptying the whole subtree does drop the container", () => {
    const { doc, line, circle } = nestedDoc();
    doc.batchRemove([line.id, circle.id]);
    expect(doc.groups).toEqual([]);
  });
});

describe("nested blocks through the clipboard", () => {
  test("copy/paste keeps the nesting instead of flattening it to siblings", () => {
    const { doc, line, circle } = nestedDoc();
    for (const e of doc.entities) e.selected = e.id === line.id || e.id === circle.id;
    const clip = new Clipboard(doc, { pushHistory: () => {}, solve: () => {} });
    clip.copy();
    clip.paste();

    // The clipboard already carried rigid/origin/angle; without the parent link
    // it recreated the pair as two TOP-LEVEL sibling blocks, silently losing the
    // nesting on an ordinary Ctrl+C / Ctrl+V.
    const fresh = doc.groups.filter((g) => g.id !== "outer" && g.id !== "inner");
    expect(fresh).toHaveLength(2);
    const pastedTop = fresh.filter((g) => g.parentGroupId === undefined);
    const pastedChild = fresh.filter((g) => g.parentGroupId !== undefined);
    expect(pastedTop).toHaveLength(1);
    expect(pastedChild).toHaveLength(1);
    expect(pastedChild[0].parentGroupId).toBe(pastedTop[0].id);
    expect(validateBlockTree(doc)).toEqual([]);
  });

  test("pasting inside Edit Block joins the block being edited", () => {
    const { doc, line } = nestedDoc();
    // Copy a loose entity from OUTSIDE any block, then paste while inside one.
    const loose = doc.add(new LineEntity({ x: 80, y: 5 }, { x: 90, y: 5 }));
    for (const e of doc.entities) e.selected = e.id === loose.id;
    const clip = new Clipboard(doc, { pushHistory: () => {}, solve: () => {} });
    clip.copy();

    enterBlockEdit(doc, "outer");
    clip.paste();

    const pasted = doc.entities.filter((e) => e.selected);
    expect(pasted).toHaveLength(1);
    // Same rule as geometry drawn there (AutoCAD BEDIT).
    expect(group(doc, "outer").entityIds).toContain(pasted[0].id);
    // The block's original member is still its own, and nothing is doubly owned.
    expect(group(doc, "outer").entityIds).toContain(line.id);
    expect(validateBlockTree(doc)).toEqual([]);
  });
});

describe("Edit Block as a mode", () => {
  test("entering pushes a path, and finishing pops exactly one level", () => {
    const { doc } = nestedDoc();
    enterBlockEdit(doc, "outer");
    expect(doc.editingBlockPath).toEqual(["outer"]);
    expect(doc.editingBlock).toBe("outer");

    enterBlockEdit(doc, "inner");
    expect(doc.editingBlockPath).toEqual(["outer", "inner"]);
    expect(group(doc, "inner").rigid).toBe(false);

    expect(exitBlockEdit(doc)).toBe(true);
    expect(doc.editingBlockPath).toEqual(["outer"]);
    expect(group(doc, "inner").rigid).toBe(true);
    expect(group(doc, "outer").rigid).toBe(false);

    expect(exitBlockEdit(doc)).toBe(true);
    expect(doc.editingBlockPath).toEqual([]);
    expect(group(doc, "outer").rigid).toBe(true);
    expect(exitBlockEdit(doc)).toBe(false);
  });

  test("entering a nested block directly enters every level above it", () => {
    const { doc } = nestedDoc();
    enterBlockEdit(doc, "inner");
    // The path is always a real chain, so the breadcrumb can never show a route
    // the document does not have.
    expect(doc.editingBlockPath).toEqual(["outer", "inner"]);
  });

  test("finishing an outer level finishes everything inside it", () => {
    const { doc } = nestedDoc();
    enterBlockEdit(doc, "inner");
    finishBlockEdit(doc, "outer");
    expect(doc.editingBlockPath).toEqual([]);
    expect(group(doc, "outer").rigid).toBe(true);
    expect(group(doc, "inner").rigid).toBe(true);
  });

  test("geometry drawn during the edit joins the block being edited", () => {
    const { doc } = nestedDoc();
    enterBlockEdit(doc, "outer");
    const drawn = doc.add(new LineEntity({ x: 1, y: 1 }, { x: 2, y: 2 }));
    // AutoCAD's block editor adds it; it used to land silently outside, so it
    // was simply not part of the block when it re-froze.
    expect(group(doc, "outer").entityIds).toContain(drawn.id);
    finishBlockEdit(doc, "outer");
    expect(blockSubtreeEntityIds(doc, group(doc, "outer"))).toContain(drawn.id);
    expect(validateBlockTree(doc)).toEqual([]);
  });

  test("a save taken several levels deep re-freezes EVERY block on the path", () => {
    const { doc } = nestedDoc();
    enterBlockEdit(doc, "inner");
    const file = serializeDoc(doc, "mid-edit") as {
      groups: { id: string; rigid?: boolean }[];
    };
    // The live document is untouched — the alternative would eject the user from
    // Edit Block every two seconds — but the FILE must reopen as blocks.
    expect(doc.editingBlockPath).toEqual(["outer", "inner"]);
    for (const id of ["outer", "inner"]) {
      expect(file.groups.find((g) => g.id === id)!.rigid).toBe(true);
    }
  });
});

/**
 * Guards for the two invariants §14 states in prose.
 *
 * Both defects fixed in this branch were violations of §14.1 committed by the
 * code implementing §14.1, and both were found by re-reading the rationale rather
 * than by anything mechanical. An invariant written down without a guard is a
 * TODO, not an invariant — so each of these fails on the defect it describes.
 */
describe("invariant guards", () => {
  test("the two computations of a PLAIN block's extent agree", () => {
    const { doc } = nestedDoc();
    const blk = group(doc, "outer");
    // `frozenBlockFields` (what a finished edit re-centres the origin on) and
    // `blockRefPoint(..., "center")` (what the bbox anchors and snaps resolve to)
    // are one fact computed in two files. They disagreed: one measured the
    // subtree, the other only the DIRECT members, so finishing an edit put the
    // origin somewhere that ignored the block's nested children.
    expect(frozenBlockFields(doc, blk).origin).toEqual(blockRefPoint(doc, blk, "center"));

    // Positive control: the two would agree vacuously on a block with no nested
    // children, which is the case that was already right. Make the nesting
    // matter by checking the shared answer actually covers the child.
    const centre = blockRefPoint(doc, blk, "center")!;
    const directOnly = { x: 5, y: 0 };
    expect(centre).not.toEqual(directOnly);

    // SCOPED TO PLAIN BLOCKS, deliberately. A linked instance is exempt: its
    // origin is where the definition's local (0,0) lands, so `frozenBlockFields`
    // returns no origin at all for one, and "fixing" that to re-centre would
    // shift every instance on the next re-materialisation. The exemption is
    // pinned by "a linked instance reopens rigid and KEEPS its origin"
    // (test/blockEditSave.test.ts) — this assertion is the other half of that
    // pair, so the rule and its exception cannot drift apart.
    blk.definitionId = "some-definition";
    expect(frozenBlockFields(doc, blk).origin).toBeUndefined();
  });

  test("no id bound for the library has a document-counter shape", () => {
    const { doc } = nestedDoc();
    const captured = captureBlockTree(doc, group(doc, "outer"));

    // A COUNTER id ("bdef1", "blk2") is unique only within one document. Ids
    // that leave — into the block library, into a file someone else opens —
    // must be globally unique, or two documents collide and the second insert
    // silently gets the first one's geometry. See plan §14.8.
    // The codebase's OWN definition of counter-shaped, not a lookalike. A second
    // copy here would be one fact in two places — the invariant this very guard
    // enforces — and the two had already diverged in draft: `^[a-z]+\d+$` misses
    // a capitalised prefix that `updateCounter` accepts.
    const escaping = [
      ...captured.definitions.map((d) => d.id),
      ...captured.definitions.flatMap((d) => (d.children ?? []).map((c) => c.definitionId)),
      ...captured.children.map((c) => c.definitionId),
    ];
    expect(escaping.length).toBeGreaterThan(0); // never vacuous
    for (const id of escaping) expect(id).not.toMatch(COUNTER_ID_RE);

    // Positive control on the PATTERN, not just the ids: a document-scoped id
    // really does match it, so the assertion above is discriminating rather
    // than a pattern nothing could ever hit.
    //
    // It must stay `nextId("bdef")` — the COUNTER. Two different things in
    // blockLibrary.ts are spelled "bdef": this one, and `newDefinitionId`, which
    // mints the hyphenated library form. Swapping the control to the generator
    // reads like the right function and quietly turns this line into "a
    // hyphenated id is not counter-shaped", which proves nothing and leaves the
    // assertion above unable to fail.
    expect(nextId("bdef")).toMatch(COUNTER_ID_RE);

    // A CAPITALISED prefix, which is what separates `updateCounter`'s pattern
    // from the `^[a-z]+\d+$` this guard nearly shipped its own copy of. Without
    // this line the two are indistinguishable on every fixture here, so mutating
    // one into the other survives as an EQUIVALENT MUTANT and the result says
    // nothing about whether asking ids.ts is load-bearing.
    expect("Bdef1").toMatch(COUNTER_ID_RE);
  });
});

describe("nested definitions", () => {
  /** A saved-library entry for a block tree, as "Save Block to Library" writes it. */
  function libEntry(doc: CADDocument, id: string): BlockDef {
    const captured = captureBlockTree(doc, group(doc, "outer"));
    return { id, name: "Fixture", updatedAt: 0, ...captured };
  }

  test("capture records the child as a REFERENCE, in the parent's local frame", () => {
    const { doc } = nestedDoc();
    const entry = libEntry(doc, "lib-a");
    expect(entry.children).toHaveLength(1);
    // outer origin (5,5) angle 0; inner origin (20,20) -> local (15,15).
    expect(entry.children![0].origin).toEqual({ x: 15, y: 15 });
    expect(entry.children![0].angle).toBe(0);
    // The child's geometry lives in the child definition, never copied into the
    // parent's own entity list.
    expect(entry.entities).toHaveLength(1);
    expect(entry.definitions).toHaveLength(1);
    expect(entry.definitions![0].entities).toHaveLength(1);
  });

  test("a saved child definition gets a LIBRARY-safe id, not a document counter", () => {
    // Two different documents each saving a nested block. `nextId("bdef")` is a
    // per-document counter, so both would mint "bdef1"; inserting both into a
    // third document makes findOrAddDefinition match on the id and hand the
    // second insert the FIRST one's geometry. Ids that leave a document have to
    // be globally unique, which is why the library's own ids are timestamp+random.
    const a = libEntry(nestedDoc().doc, "lib-a");
    const b = libEntry(nestedDoc().doc, "lib-b");
    const idA = a.definitions![0].id;
    const idB = b.definitions![0].id;
    expect(idA).not.toBe(idB);
    expect(idA).not.toMatch(/^bdef\d+$/);
  });

  test("finishing a block re-centres its origin over the WHOLE block", () => {
    const { doc, line } = nestedDoc();
    // The outer block owns one line at (0,0)-(10,0) and contains a child block
    // whose circle sits at (20,20) r3. Measuring only the direct members would
    // centre the origin on the line alone and ignore everything nested.
    enterBlockEdit(doc, "outer");
    finishBlockEdit(doc, "outer");
    const o = group(doc, "outer").origin!;
    // Subtree bbox: x [0,23], y [-0.0,23] -> centre (11.5, 11.5); the line-only
    // bbox would be (5, 0).
    expect(o.x).toBeCloseTo(11.5, 6);
    expect(o.y).toBeCloseTo(11.5, 6);
    expect(line.a).toEqual({ x: 0, y: 0 });
  });

  test("inserting a saved nested block rebuilds the nesting", () => {
    const { doc } = nestedDoc();
    const entry = libEntry(doc, "lib-a");
    const target = new CADDocument({ width: 300, height: 200 }, "mm");
    insertLinkedBlock(target, entry, { origin: { x: 100, y: 100 } });

    expect(target.groups).toHaveLength(2);
    const parent = target.groups.find((g) => g.parentGroupId === undefined)!;
    const child = target.groups.find((g) => g.parentGroupId !== undefined)!;
    expect(child.parentGroupId).toBe(parent.id);
    expect(child.origin!.x).toBeCloseTo(115, 6);
    expect(child.origin!.y).toBeCloseTo(115, 6);
    expect(validateBlockTree(target)).toEqual([]);
    // Both definitions travelled with the library entry.
    expect(target.blockDefinitions).toHaveLength(2);
  });

  test("scale composes down the tree: parent 2 x child 3 puts the child at 6", () => {
    const doc = new CADDocument({ width: 400, height: 400 }, "mm");
    doc.blockDefinitions.push(
      {
        id: "d-child",
        name: "Child",
        entities: [entityToSnapshot(new CircleEntity({ x: 0, y: 0 }, 1))],
      },
      {
        id: "d-parent",
        name: "Parent",
        entities: [entityToSnapshot(new CircleEntity({ x: 0, y: 0 }, 1))],
        children: [{ definitionId: "d-child", origin: { x: 10, y: 0 }, angle: 0, scale: 3 }],
      },
    );
    const { entities, groups } = materializeDefinitionTree(
      doc,
      doc.blockDefinitions[1],
      { origin: { x: 0, y: 0 }, scale: 2 },
      { groupId: "g-parent", name: "Parent" },
    );
    const parentCircle = entities[0] as CircleEntity;
    const childCircle = entities[1] as CircleEntity;
    expect(parentCircle.radius).toBeCloseTo(2, 9);
    // 2 (parent) x 3 (relative child) = 6. `group.scale` is ABSOLUTE, so it
    // records 6, while the definition's child ref records the relative 3.
    expect(childCircle.radius).toBeCloseTo(6, 9);
    // The child's placement is scaled by the PARENT's factor only.
    expect(childCircle.center.x).toBeCloseTo(20, 9);
    expect(groups[1].scale).toBe(6);
  });

  test("a scaled parent bakes the same factor into a nested child", () => {
    const { doc, circle } = nestedDoc();
    scaleBlock(group(doc, "outer"), doc, 0, 0, 2);
    expect(circle.radius).toBeCloseTo(6, 9);
    expect(group(doc, "inner").origin).toEqual({ x: 40, y: 40 });
  });

  test("a definition that loses its last child drops the key, not just the value", () => {
    const { doc } = nestedDoc();
    const def: (typeof doc.blockDefinitions)[number] = {
      id: "d-parent",
      name: "Parent",
      entities: [],
      children: [{ definitionId: "d-gone", origin: { x: 0, y: 0 }, angle: 0 }],
    };
    doc.blockDefinitions.push(def);
    repairBlockTree(doc);
    // `{ children: undefined }` still HAS the key, and `serializeDoc` spreads the
    // definition straight through — so the schema, whose every $defs is
    // additionalProperties:false, would be handed a present property with no
    // value. `toEqual` cannot see the difference; `in` can.
    expect("children" in def).toBe(false);
    const file = serializeDoc(doc, "dropped") as {
      blockDefinitions: Record<string, unknown>[];
    };
    const written = file.blockDefinitions.find((d) => d.id === "d-parent");
    expect(written && "children" in written).toBe(false);
  });

  test("round trip: a nested document reloads with its nesting intact", () => {
    const { doc } = nestedDoc();
    const file = serializeDoc(doc, "nested") as {
      groups: { id: string; parentGroupId?: string }[];
    };
    expect(file.groups.find((g) => g.id === "inner")!.parentGroupId).toBe("outer");

    const reopened = new CADDocument({ width: 300, height: 200 }, "mm");
    reopened.restore(doc.snapshot());
    expect(group(reopened, "inner").parentGroupId).toBe("outer");
    expect(reopened.blockTreeRepairs).toEqual([]);
  });
});
