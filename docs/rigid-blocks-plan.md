# Rigid Blocks (solver-aware grouping) — Design Plan

Status: **Phase 0, 1, 1.5, 2a, 2b and 2c shipped** (2026-08-26), plus a
post-plan polish pass (#139–#148, 2026-08-27) — the rigid-blocks feature is
complete.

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
  as normal); on **Done** reset `origin`/`angle` and re-freeze.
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
| **Keyboard** | `Ctrl+G` Make Block · `Shift+Ctrl+G` Explode Block · `Ctrl+Shift+G` Edit Block |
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

