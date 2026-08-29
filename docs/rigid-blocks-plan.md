# Rigid Blocks (solver-aware grouping) — Design Plan

Status: **Phase 0, 1, 1.5, 2a, 2b, 2c and 3 shipped**, plus a post-plan polish
pass (#139–#148, 2026-08-27) and the two data-loss fixes (#151, #152).

Phase 3 — nested blocks, and Edit Block as a real mode — landed 2026-08-28. It
was designed before any code, in §14; §13 is the constraint set that fed it and
§12 is the audit that produced both. Read §14 for the model as built.

The audit note that used to stand here said the feature was NOT complete, and it
was right: driving the app and the file format rather than reading the suite
found two data-loss bugs and a set of missing conventions that 3,030 green tests
did not.

## 1. Motivation

Two separate problems, one feature:

1. **Findability.** Group/Ungroup today lives *only* in the Properties bar
   (`src/ui/propertiesBar.ts`, `buildCreateGroupSection` / `buildGroupSection`).
   Users looking in the Edit menu or the right-click menu never find it.
2. **Solver coupling.** `GroupDef { id, name, entityIds }`
   (`src/model/document.ts:559`) is a bare membership list the solver never reads,
   so grouping does nothing for the ~1.5 s large-coupled-sketch solve.

A solver-aware **Block** (SolidWorks sketch term; Fusion "Component") fixes both:
it is a first-class, discoverable object **and** a solver construct that collapses
many degrees of freedom into one rigid transform.

## 2. Core concept

| | Loose group (today) | Block (new) |
|---|---|---|
| Membership | `entityIds` | `entityIds` |
| Solver role | none | collapses members to one rigid transform |
| DOFs | per-entity (unchanged) | **3** — `(tx, ty, θ)`, no scale |
| Move / rotate | tool applies transform per member | tool updates the block transform |
| Can a dimension pull members apart? | yes | **no** |
| Perf on large coupled sketches | none | solves in O(#blocks + outside), not O(n²) |

A **Block is the user-facing grouping primitive.** Loose groups remain, but only as
an internal mechanism (they already track generator-feature output so "Ungroup"
explodes a feature to plain geometry). They stop being a user-facing "group."

## 3. Data model & `.rcam` schema (additive)

Keep `GroupDef` as the underlying container and extend it:

```ts
// src/model/document.ts
export interface GroupDef {
  id: string;
  name: string;
  entityIds: string[];
  /** When true the group is a rigid block; origin/angle are required. */
  rigid?: boolean;          // NEW — default false (loose)
  origin?: Vec2;            // NEW — block base point, world mm
  angle?: number;           // NEW — block rotation, radians
}
```

User-facing vocabulary is "Block"; internally it is still `GroupDef` with
`rigid: true`. This reuses all existing plumbing (persistence, clipboard, design
tree, SVG export).

Schema change is **additive**: `groups[]` elements may carry `rigid`, `origin`,
`angle`. Old files load as loose groups. Update `public/schema/rcam-v3.schema.json`
and `docs/rcam-format-v3.md`. `serializeDoc` (`src/io/fileio.ts:227`) already writes
`groups: snap.groups` — the new fields just need to flow through
`snapshot()` / `restore()`.

## 4. Commands & reversibility

Rigidity is fully reversible. Four commands, all single history steps (undo/redo
covers each):

| Command | Effect | Reversible? |
|---|---|---|
| **Make Block** | freeze the selection into a rigid block | yes (undo) |
| **Edit Block** | temporarily unfreeze to edit members; re-freeze on Done | yes |
| **Remove from Block** | extract one member to plain geometry, keep the block | yes (undo) |
| **Explode Block** | dissolve the whole block to plain geometry | yes (undo) |

### 4.1 Coordinate model

- A block stores its base point `origin` and rotation `angle`. **Members keep
  their normal world coordinates** — nothing is rewritten at freeze.
- The block's local offsets are derived on demand, never stored: for a member at
  world `w`, its offset is `r = R(-angle)·(w - origin)`.
- **Make Block** — set `origin` to the selection's bbox center, `angle = 0`.
  Members stay put.
- **Move / Rotate** — re-project each member `w' = R(θ')·r + origin'` and update
  `origin`/`angle` (the transform tools already loop members; they just also write
  the block's transform).
- **Edit Block** — temporarily stop treating the block as rigid (members editable
  as normal); on **Done** re-centre `origin` on the members' bbox and re-freeze.
  The **angle is kept, not reset** (#144): editing a block's shape must not level
  a rotated block. Shipped as `frozenBlockFields`.
- **Remove from Block** — drop the member's id from `entityIds`. Nothing else
  moves (the member is already at world).
- **Explode Block** — delete the block record. Members are already world.

Keeping members in world space is the point: the renderer, CAM generators,
snapping, and exporters stay untouched, and Explode/Remove are trivial (no bake).

### 4.2 Feature-linked blocks

If the block is a generator feature's output group, **Explode** (and **Remove**)
must also drop the feature — the same "Ungroup = explode to plain geometry" rule
already in `propertiesBar.ts:2060`.

## 5. UI & findability

All four commands must be reachable from **every** place a user looks:

| Surface | Actions |
|---|---|
| **Edit menu** | Make Block, Edit Block, Remove from Block, Explode Block (enabled by selection) |
| **Context menu** (right-click) | same four |
| **Keyboard** | `Ctrl+G` Make Block · `Ctrl+E` Edit / Finish Block · `Ctrl+Shift+G` Explode Block |
| **Design tree** | block folder with a rigid badge (🔒/⛓); right-click → Edit / Remove / Explode |
| **Properties bar** | keep existing Group section; add block controls |

Decision: Group/Ungroup move **out of the Properties-only ghetto** into Edit +
context menu + shortcuts + design tree. The Properties bar stays a detail
inspector, not the only entry point.

## 6. Solver model (correctness-critical)

In `solve()` (`src/solver/solver.ts:131`) variables are built from
`ent.dofPoints()` / `ent.dofScalars()`. For a rigid block this changes to:

- **Remove** all member point/scalar variables.
- **Add 3 transform variables** `tx`, `ty`, `θ` for the block.
- Member world position is derived, not free:
  `world(p) = R(θ) · local(p) + (tx, ty)`.

### 6.1 Resolving member geometry through the transform

The solver already writes its variables into the entities before evaluating
residuals (`setCX` / `evalR` in `solver.ts`). Extend that step: when a block's
`(tx, ty, θ)` variables are set, **re-project its members** to
`world = R(θ)·r + (tx, ty)` — where `r` is the member's local offset, captured
once at solve start. The residual functions (`constraintResiduals`,
`dimensionResiduals`, `bindingResidualAt`) stay unchanged; they keep reading
`ent.getPoint()` as today.

This is the single most delicate piece: get the re-projection wrong and the solve
silently yields wrong geometry. (`Geo` is only `(id) => Entity`, a lookup — not the
integration point; the re-projection lives in the solver's variable-set step.)

### 6.2 Constraint-boundary rules

| Constraint spans… | Rule |
|---|---|
| Both endpoints in the **same** block | **internal** → already satisfied; drop from solve (validate once at Make Block) |
| One endpoint in a block, the other **outside** | **cross-boundary** → residual uses the member's transformed world point, driving `(tx,ty,θ)` |
| `fixed` on a member | fixes the **whole block** transform (removes its 3 DOFs) |
| Center constraint with a rigid mover | cross-boundary: drives the block transform |

### 6.3 Driving dimensions

- **Both anchors inside a block** → the dimension can't drive frozen geometry; at
  Make Block it is **demoted to reference** with a status-bar note (never silently
  ignored).
- **One anchor inside, one outside** → drives the block transform.

### 6.4 Partitioning

The connected-component partitioning must treat a block as a **single node** in the
constraint graph. A block + an outside entity connected by a constraint form one
component containing the block's 3 DOFs and the outside entity's DOFs. This is
where the speedup comes from: 400 members become 1 node.

## 7. Transform tools

Today `rotateTool` / `scaleTool` / `selectTool` detect a group via `groupOf()` and
apply the transform **per member**. For a block they must **update the block's
`origin`/`angle`** instead (never touch member geometry), or repeated rotate
compounds floating-point drift.

- **Move** → update `origin`.
- **Rotate** → update `angle`.
- **Scale** → v1 **bakes** the scale into the local geometry and re-freezes (Fusion
  "Scale" / SolidWorks block-scale-at-insert are one-time, not a live DOF). Blocks
  stay 3-DOF.

## 8. Edge cases

1. **Overlapping blocks** — v1: an entity belongs to **at most one block** (enforce
   at Make Block). No nesting.
2. **WCS origin entity** — never groupable (already special-cased).
3. **Arcs & image angle** — `normalizeImageAngles` (`solver.ts:624`) must account
   for block `θ` so it doesn't leave `−15750°` artifacts.
4. **Text / images** — rigid members keep scalars frozen; text reflow via driving
   dimensions is rejected per §6.3.
5. **Undo/redo, clipboard, SVG export** — carry `rigid`/`origin`/`angle` through
   (`clipboard.ts`, `svgExport.ts`, `serializeDoc`).
6. **Features & patterns** — a feature's output group may be a block, but
   Explode/Remove drops the feature (per §4.2). Patterns are distinct; out of scope.

## 9. Phasing

- **Phase 0 — findability only (no solver change, ~1–2 days). ✅ SHIPPED (#130).**
  Surface Make/Edit/Remove/Explode for the *existing* loose group in Edit menu,
  context menu, shortcuts, and design tree. Closes the discoverability gap.

- **Phase 1 — Blocks. ✅ SHIPPED (#131, #132).** `rigid`/`origin`/`angle` + schema;
  solver transform variables + `Geo` resolver + boundary rules + partitioning;
  transform tools update the block; Make/Explode/Remove; tests + a benchmark
  showing the 400-segment chain solves in O(#blocks + outside).

- **Phase 1.5 — Edit Block. ✅ SHIPPED (#133).** Ships the §4.1 model: temporarily
  unfreeze a block (members edit as loose entities), then re-freeze with a fresh
  origin/angle. The §9 "render/selection/tools/solver all in block-local space"
  variant is deferred — not needed for the §4.1 semantics.

- **Phase 2 — reusable blocks.**

  - **2a ✅ SHIPPED (#134).** Saved-block library (`src/model/blockLibrary.ts`) +
    `Save Block to Library` / `Insert Block…`. Members are captured in a canonical
    local frame (`captureBlock`) and re-materialised with a fresh id
    (`entityFromSnapshot`, extracted from `CADDocument`). Insert-time **uniform
    scale** is bake-on-scale (Q1); insertion copies geometry — the "saved block"
    model, not yet a live instance.

  - **2b — linked instances (Fusion "component").**

    - **2b.1 ✅ SHIPPED (#135).** The data model: `BlockDefinition` +
      `doc.blockDefinitions`, `GroupDef.definitionId`, `.rcam` schema +
      serialization, `insertLinkedBlock` (dedups by id) and a "Linked instance"
      insert option. Two inserts of the same saved block now share one definition.

    - **2b.2 ✅ SHIPPED (#136).** Live re-materialization: editing a linked
      instance captures its edited members back into the shared definition
      (scale-aware) and re-projects every instance at its own origin/angle/scale.
      `finishBlockEdit` is shared by the Edit Block command and the design tree;
      dangling constraints/dimensions/operations on the old members are pruned.

  - **2c ✅ SHIPPED (#137).** Block-level dimensioning: a rigid block's origin and
    its members' bbox corners/edges/centre resolve as reference points through
    `docGeo` (`blockRefPoint` / `BlockRefEntity` / `isBlockRef`). A block-level
    driving dimension (e.g. origin-to-stock) moves the block's transform; an
    internal bbox-to-bbox dimension stays reference. `pruneReferences`,
    `refVisible` and the import check all recognise block ids.

- **Phase 3 — nested blocks. SHIPPED** (2026-08-28), together with the §12.2 mode
  work, which its data model shapes. `GroupDef.parentGroupId` +
  `BlockDefinition.children`; the 3 DOFs belong to the outermost *frozen*
  ancestor, so a nested block adds none; `editingBlockId` → `editingBlockPath`;
  double-click enters, Escape pops, the canvas dims and the status bar carries a
  breadcrumb; Explode goes down one level. The three invariants JSON Schema
  cannot express are reported by `aiCheck` and repaired on load. See §14.

- **Post-plan polish ✅ SHIPPED (#139–#148).** Fixes and refinements found once
  blocks were used for real:

  - **#139/#140** — a dragged block no longer snaps to its own reference points,
    and a fully-hidden block offers none.
  - **#141/#143** — the Edit Block state is surfaced in the UI, and Make Block is
    refused while another block is being edited.
  - **#142** — dragging a block pins it so cross-boundary constraints resist the
    move rather than rotating the block.
  - **#144/#146** — a block's rotation survives Edit Block, including a rotation
    made *during* the edit.
  - **#145** — bbox-anchored block dimensions are reference-only (they never
    drive the block's rotation).
  - **#147** — the bbox edge midpoints (`mid_b`/`mid_r`/`mid_t`/`mid_l`) are
    snap/dimension points too.
  - **#148** — the block's `origin` wins the pick tie over its coincident centre,
    and saved blocks / linked definitions can be renamed.


## 10. Decisions (resolved, "proper CAD" rationale)

- **Q1 — Scale:** bake-on-scale, not a persistent DOF. Blocks stay 3-DOF.
- **Q2 — Rigidity scope:** full block (size + position + rotation frozen). Members
  resize via Edit Block, not on the instance.
- **Q3 — Trigger:** "Make Block" *is* the grouping action (SolidWorks). No separate
  "Make Rigid" step. Loose groups remain internal only.
- **Naming:** "Block" (SolidWorks sketch term); "Component" (Fusion) is the
  alternative and the doc is agnostic to the final word.

## 11. Risks & mitigations

- **Silent geometry corruption** (biggest). Mitigate with existing convergence
  tests + new property tests asserting block members keep relative distances to
  machine precision.
- **`Geo` resolver regression.** It is the choke point for all residuals; keep the
  loose path byte-identical when no blocks exist.
- **Edit Block complexity.** Ship after Make/Explode/Remove (Phase 1.5).
- **Feature/pattern interaction.** Keep "Explode/Remove drops the feature" as the
  single forget gesture.



## 12. Audit 2026-08-28 — what is not done

`npm run validate` was fully green (309 files / 3,030 tests) with both bugs below
live. Neither is visible to a unit test: one lives in the file format, the other
in id churn. Both were reproduced with executable tests before being written down.

### 12.1 Bugs

1. **A save taken mid-`Edit Block` destroyed the block. ✅ FIXED** (this branch).
   Edit Block sets `rigid = false`; `editingBlockId` is in `snapshot()` but not in
   the file, so persisting mid-edit wrote a plain loose group carrying orphan
   `origin`/`angle` — the block was gone on reopen. Entering the edit calls
   `emitChange()` and autosave fires 2 s later, so **no user action was required**.
   `serializeDoc` now re-freezes the block in the FILE alone; finishing the edit
   for real on save would eject the user from Edit Block every two seconds, which
   is worse than the bug. `frozenBlockFields` is the shared freeze rule.

2. **Editing a LINKED instance empties every CAM op on its geometry. ❌ OPEN.**
   `rematerializeInstances` (`model/blockLibrary.ts`) deletes members and re-adds
   them with fresh ids; `pruneReferences` then filters `op.entityIds` to survivors
   and leaves `[]`. Constraints and dimensions on those members go the same way.
   The op stays in the list, correctly named, bound to nothing.
   `cam/lint.ts` ("no geometry and will cut nothing") does catch it at export, so
   it will not silently cut air — but the binding is lost silently at edit time,
   on the flagship Phase 2b workflow. **Fix = id-stable re-materialization** (reuse
   member ids positionally). This is a prerequisite for Phase 3: nested
   definitions would churn ids at every level.

### 12.2 Edit Block is a flag, not a mode

`doc.editingBlockId` is a field three UI files consult. In AutoCAD (`BEDIT`),
Fusion, Illustrator, Inkscape and Figma, "edit this thing" is a *context you are
inside of*, with a visible boundary and a universal way in and out. Missing:

- **No double-click to enter** on canvas — `tools/selectTool.ts` `onDoubleClick`
  chain-selects instead. This is the most universal gesture in the category.
- **Escape does not exit** — `app.ts` clears the selection and leaves you in.
- **The canvas shows nothing.** `editingBlockId` is read only by `designTree.ts`
  and `propertiesBar.ts`; the renderer never sees it. No dimming of non-members,
  no status row. Deselect and there is no indication anywhere that you are in the
  mode — which is what made 12.1.1 so quiet.
- **Geometry drawn during the edit is never added to the block.**
  `finishBlockEdit` re-freezes only the original `entityIds`, so a new line
  silently lands outside. AutoCAD's block editor adds it.

All four are the same missing thing, and their fix is shaped by §13 — do not
build a single-level mode first.

**✓ ALL FOUR FIXED 2026-08-28**, with nesting, per §14.7. `e2e/nested-blocks.e2e.ts`
holds them down where the unit suite cannot: it asserts the breadcrumb has a real
layout box (happy-dom reports a `display:none` control as visible) and that the
canvas actually repaints dimmed (happy-dom does not paint at all).

## 13. Phase 3 — nested blocks (design constraints)

Nesting is wanted. AutoCAD, Fusion and SolidWorks all support it natively and it
is routine work: a fixture block containing a hole-pattern block, a title block
containing a logo.

### 13.1 Today it is prevented, not handled

Every creation path is guarded, verified 2026-08-28: the Make Block command
(`enabled` plus a hard re-check inside `run`), the Properties bar (reached only
when no selected entity is in *any* group), and the design-tree menu. Paste,
Insert Block and Insert Linked all mint fresh entity ids, so overlap is
structurally impossible through them.

**Nothing validates it on load.** The schema cannot express "entityIds are
disjoint across groups", and neither `applyFile` nor `io/aiCheck.ts` checks. That
matters because this app has an AI/MCP write surface: ask an assistant for a block
inside a block and it will produce exactly this, and `aiCheck` will pass it.

Driving such a file: it **converges, and rigidity holds to 1e-6** — no tearing, no
NaN. But `blockByEntity` is a flat `Map` keyed by entity id, so the last block in
iteration order wins and `reprojectBlocks` overwrites the shared member each
iteration. The inner block's origin never moves: its 3 transform variables are
**phantom DOFs**. The Jacobian is rank-deficient by 3 per nested block, which
inflates the reported DOF count and gives the rank guard freedoms that do not
exist. A disjointness check in `aiCheck` and on import is cheap insurance while
nesting is unsupported.

### 13.2 Two persisted shapes have to change

This is why Phase 3 should precede the §12.2 mode work rather than follow it:

- `doc.editingBlockId: string | null` → a **path/stack**. Escape pops one level;
  the breadcrumb shows where you are. It is already in `snapshot()` and read in
  six places.
- `BlockDefinition.entities: EntitySnapshot[]` → must allow **child block
  references**. Today it is a flat snapshot list with no groups, and
  `captureBlock` clones members straight to snapshots, so a child block is not
  merely unguarded — it is **unrepresentable**. This is a `.rcam` schema change,
  so it carries the usual checklist: schema, format doc, llms.txt, kitchen-sink.

**~45 call sites assume one block per entity**: 23 `.groupOf(` across 10 files
(it returns the *first* match), 10 `blockByEntity` uses in the solver, and 12
`singleBlockOf`/`editingBlockOf`. Nesting changes what all of them mean. That
count only grows, and every `.rcam` written before the schema change is another
file in the flat shape.

### 13.3 Decide these before building

- **Cycle detection is day one, not bolted on.** A definition containing an
  instance of itself. AutoCAD refuses it outright. Enforce at insert *and* at
  load, for the same reason as the disjointness check above.
- **"Explode Block" becomes ambiguous.** In AutoCAD, exploding a nested block
  goes down *one level* and reveals the child block references; it does not
  flatten to geometry. Pick deliberately.
- **Q1 (bake-on-scale) needs re-examining under nesting** — a scaled parent
  containing a scaled child composes two bakes, and §7's "blocks stay 3-DOF"
  rationale was written for the flat case.

## 14. Phase 3 design — nested blocks + Edit Block as a mode

Written 2026-08-28 before any code, per §13. The conventions below were taken
from AutoCAD (`BEDIT` / `REFEDIT` / `EXPLODE`), Fusion component activation, and
SolidWorks blocks; where they agree, RapidCAM does what they do.

### 14.1 The shape: a forest of blocks over world-space members

Nesting does **not** change §4.1's invariant — *members keep world coordinates,
nothing is rewritten at freeze*. That invariant is what keeps the renderer, CAM,
snapping and the exporters out of this change, and it survives nesting intact.

```ts
export interface GroupDef {
  id: string;
  name: string;
  entityIds: EntityId[];      // DIRECT entity members only
  parentGroupId?: string;     // NEW — the block this block is nested in
  rigid?: boolean;
  origin?: Vec2;
  angle?: number;
  definitionId?: string;
  scale?: number;
}
```

**Why a parent pointer, not `childGroupIds`.** The bug class §13.1 describes is
*one thing claimed by two owners* — a flat `Map` where the last writer wins. A
child-pointer array can list the same group under two parents and still compile;
a parent pointer cannot. One field, one owner, structurally. It is also the shape
the document already uses for entity membership (an entity is in at most one
group's `entityIds`), so both halves of the invariant are stated the same way.
Child order carries no meaning — unlike `entityIds`, which is positional for
id-stable re-materialization — so nothing is lost by deriving children with a
scan.

**Three invariants**, checked on load and enforced at every mutation:

1. **Disjoint** — an entity id appears in at most one group's `entityIds`.
2. **Forest** — `parentGroupId` names an existing group, and following it
   terminates (no cycle).
3. **Acyclic definitions** — the `BlockDefinition → children[].definitionId`
   graph has no cycle. A definition may not contain itself at any depth.

(1) is the check §13.1 asks for and is worth having whether or not nesting
exists; (2) and (3) are new with it. All three live in one exported validator, so
`aiCheck`, file import and the MCP write surface cannot drift apart.

### 14.2 Who carries the degrees of freedom

A block is rigid, so **everything inside it, including child blocks, is frozen
relative to it**. The whole subtree is one rigid body. Therefore:

> The 3 transform DOFs belong to the **outermost *frozen* ancestor** — the
> `dofRoot`. Descendant blocks contribute **no variables at all**.

This kills the phantom-DOF defect in §13.1 outright rather than patching it: a
nested block never had freedoms to double-count. `blockByEntity` maps every
entity in a subtree to its `dofRoot`, so it is a function again rather than a
last-writer-wins map.

"Outermost **frozen**" — not simply outermost — is what makes Edit Block fall out
for free. While editing parent `B`, `B.rigid` is false, so `B` carries nothing
and its direct members are ordinary free entities; child `A` is still rigid, so
`A` becomes its own `dofRoot` and moves as a unit *inside* the edit. Finish the
edit and `A`'s freedoms are re-absorbed into `B`. That is precisely SolidWorks'
behaviour, and it needs no special case.

`reprojectBlocks` gains one job: it already re-derives member points from the
root transform; it must also re-derive each descendant block's stored
`origin`/`angle`, since those are referable anchors (Phase 2c) that would
otherwise stay behind when the root moves.

### 14.3 What `groupOf` means now

`groupOf` keeps its meaning — the **direct** group of an entity — and stays
correct. The call sites split three ways, and each was opened:

| Question the call site is really asking | Helper |
|---|---|
| "which group directly owns this entity?" | `groupOf` (unchanged) |
| "which block does a click here select / drag?" | `selectionBlockOf` — the outermost block **not on the edit path** |
| "whose 3 DOFs move this entity?" | `dofRootOf` — the outermost **frozen** ancestor |

`selectionBlockOf` is the Illustrator/Fusion rule: from outside, clicking any
nested part selects the whole outer block; once you are inside a block, clicking
selects at that level. Membership tests that used `group.entityIds` become
`blockSubtreeEntityIds(doc, group)` wherever the question is "the whole block".

### 14.4 Definitions hold child references (the `.rcam` change)

```ts
export interface BlockDefinition {
  id: string;
  name: string;
  entities: EntitySnapshot[];   // direct members, canonical local frame
  children?: BlockChildRef[];   // NEW — nested block references
}
export interface BlockChildRef {
  definitionId: string;  // -> another BlockDefinition
  name?: string;         // instance name override
  origin: Vec2;          // placement in the PARENT definition's local frame
  angle: number;         // radians, relative to the parent
  scale?: number;        // RELATIVE to the parent (default 1)
}
```

This is AutoCAD's model: a block definition contains block *references*, which is
what makes "edit the child, every parent updates" work at all. A plain (unlinked)
child block being captured into a definition is promoted to a definition of its
own, exactly as AutoCAD mints an anonymous `*U` block — a nested block is always
a definition, so the format has one shape rather than two.

These are additive optional fields on `group` and `blockDefinition`, so this
extends v3 rather than minting v4 — the same precedent as `rigid`/`origin`/`angle`
(7eeac4b) and `definitionId`/`scale` (415e2c8), both added inside v3. Every
`$defs` is `additionalProperties: false`, so the schema, `docs/rcam-format-v3.md`,
`public/llms.txt` and the kitchen-sink example move in the same commit.

### 14.5 Q1 (bake-on-scale) re-examined under nesting — it holds

A scaled parent holding a scaled child composes two bakes. Because every block
scale is **uniform**, composition along a path is scalar multiplication: there is
no anisotropy to accumulate and no reason to promote scale to a DOF. Blocks stay
3-DOF.

The one thing that must not drift is what `scale` *means* in each place:

- `GroupDef.scale` — **absolute**: this instance's geometry relative to its
  definition. Unchanged meaning, so no migration.
- `BlockChildRef.scale` — **relative** to the parent definition.

Materialize composes (`childGroup.scale = parentScale × ref.scale`); capture
divides (`ref.scale = childGroup.scale / parentGroup.scale`). Written down here
because mixing the two silently rescales nested geometry by the parent's factor,
and no green test would show it.

### 14.6 Explode goes down one level

AutoCAD's `EXPLODE` on a nested block yields the child *block references*, not
loose geometry; you explode again to go deeper. RapidCAM matches: exploding block
`P` deletes `P`'s group record, leaves `P`'s direct entities loose, and promotes
`P`'s child blocks to top level (clearing their `parentGroupId`). They stay
blocks. "Remove from Block" likewise detaches a fully-selected child block from
its parent rather than tearing the child's members out of it.

### 14.7 Edit Block becomes a mode (§12.2)

`doc.editingBlockId: string | null` → `doc.editingBlockPath: string[]`, outermost
first. It lives in the undo snapshot only — it was never in the `.rcam` (§12.1.1
writes the *frozen* form to the file), so this is not a format change.

| Gesture | Behaviour | Precedent |
|---|---|---|
| Double-click a block | enter it (descend exactly one level) | AutoCAD, Illustrator, Figma, Fusion |
| Double-click inside an entered block | enter the **child** block under the cursor | same |
| `Escape` | pop one level; at the top, clear the selection as today | universal |
| Breadcrumb / status row | shows the path you are inside | Fusion, Illustrator |
| Non-members | dimmed on canvas | Fusion, Illustrator, Inkscape |
| Geometry drawn during the edit | joins the block being edited | AutoCAD `BEDIT` |

Every block on the path is unfrozen (`rigid = false`) while it is on the path;
popping re-freezes that level through the existing `frozenBlockFields`, so the
mid-edit-save fix (#151) and the linked-instance re-capture (#136) keep working,
one level at a time.

### 14.8 What landed, and what it changed on the way

Built in the order below. Three things the design did not anticipate, all found
by building it:

- **`pruneReferences` deleted any group with no direct entities.** Under nesting
  a container block holding only child blocks is legitimate, and the old test
  removed it — taking its children's parent pointer with it — the first time
  anything was deleted. It now tests the whole subtree, which also keeps the pass
  single: a surviving group's ancestors all survive, so no parent pointer is left
  dangling. `pruneBlockDefinitions` had the matching hole: a nested definition is
  referenced by another DEFINITION, never by a group, so a membership count alone
  deleted every child definition on the first prune.

- **`snapshot()` and `restore()` each spelled out the `GroupDef` field list.**
  Six fields had been added that way, with nothing making the two copies agree; a
  field present in one and missing from the other survives a snapshot and is lost
  through restore, which is undo silently dropping it. One `cloneGroup` now.

- **A document-scoped id escaped into the library.** `captureBlockTree` minted
  child definition ids with `nextId("bdef")`, a per-document counter, and wrote
  them to `localStorage`. Two documents each saving a nested block both mint
  `bdef1`; insert both into a third and `findOrAddDefinition` matches on the id
  and hands the second insert the FIRST one's geometry — silently wrong
  geometry, the worst failure shape this codebase has.

  **The rule, which will be crossed again:** an id that stays inside one document
  is a COUNTER (`nextId("blk")`, `nextId("bdef")`, `ent`—); an id that leaves the
  document — into the block library, into a `.rcam` someone else opens, into
  anything shared — must be globally unique (timestamp+random, as `newBlockId`
  and now `newDefinitionId` are). The two must never cross. A counter id that
  escapes does not collide until two documents meet, which is long after the
  code that minted it looked correct.

- **`rematerializeInstances` replaced group objects instead of assigning onto
  them.** A caller holding an instance across a re-materialization — the Edit
  Block command and the design tree both do — was left mutating a detached
  object and seeing `rigid: false` for a block the document had re-frozen. Caught
  by an existing test, which is the one place the flat suite was already right.

Two decisions moved from where §14 left them:

- **Make Block inside an edit now NESTS** rather than being refused (#141's rule
  was written before nesting existed). The members leave the parent, so
  disjointness holds. The two tests that pinned the old refusal were rewritten to
  that invariant, not deleted.
- **Make Block over a loose group's members is now refused.** The command allowed
  it while the Properties bar already refused it, and the result was an entity in
  two groups — the very thing §14.1 makes an invariant. This is a STOPGAP, not the
  design; see §14.10.

### 14.10 Feature groups should become blocks, not be refused

The refusal above is the conservative reading, and it costs something real: you
can no longer Make Block from a generator feature's output. Recording the
intended resolution here so "refused" does not harden into the design.

Two alternatives were considered and one is wrong:

- **Nest the loose feature group under a new rigid block — REJECTED.** It puts a
  parent block over a group whose membership the generator rewrites on every
  regeneration: two owners for one fact, which is the exact class §14.1 exists to
  remove.
- **Promote the feature's own group to rigid — the intended fix.** One group, one
  owner. §4.2 already contemplates it ("a feature's output group may be a
  block"), and most of the machinery is in place: `replaceInstanceEntity`
  (`model/document.ts`) already preserves ids through a regeneration — the same
  principle as the §12.1.2 fix — and `regenerateFeature` already maintains
  `group.entityIds` across added/removed ids. What is missing is re-centring the
  block's `origin` after a regeneration changes the geometry's extent.

That last piece is real work and does not belong bolted onto this change, so the
refusal ships. When it is built, the refusal goes away rather than being
softened.

### 14.9 The order it was built in

1. Invariant validator + `aiCheck` / import wiring (§14.1) — useful on its own.
2. Model helpers and the three-way `groupOf` split (§14.3), plus two
   `pruneReferences` fixes: a container block holding only child blocks must
   survive, and a definition referenced by *another definition* must not be
   pruned.
3. Solver `dofRoot` model (§14.2).
4. `editingBlockPath` + the four commands under nesting.
5. Capture / materialize with children; schema + docs + kitchen sink (§14.4).
6. Edit Block mode: double-click, Escape, dimming, breadcrumb, draw-into-block.
