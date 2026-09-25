# Adding an entity type

Written from actually doing it twice — `ellipse` (#243) and `polybezier`
(#248). The counts and the order below are what those changes cost, not an
estimate.

The second one is why §5 exists. Everything in §1–§4 was already written down
after the ellipse and it held; every real bug in the second pass was in the UI
ripples, which nothing forces and nothing had described.

The headline: **the compiler forces 9 of the places, and the `instanceof` chains
force none.** Those chains are where a new type draws perfectly, saves perfectly,
and is never cut — with nothing on screen to say so. Work the compiler first
because it is free, then go after the chains deliberately.

## 1. Declare it, then read the compiler's list

Add the member to `EntityType` and to `ENTITY_TYPES` in
[src/model/entities.ts](../src/model/entities.ts), then run `npx tsc --noEmit`.
That one edit produced exactly these errors, and they are your first checklist:

| Site | What it is |
|---|---|
| `document.ts` — `snapshot()` | exhaustive `never` switch |
| `document.ts` — `restore()`'s `KNOWN_ENTITY_TYPES` | `Record<EntityType, true>` |
| `ui/designTree.ts` | exhaustive `never` switch (tree label) |
| `ui/propertiesBar.ts` | exhaustive `never` switch (which section to build) |
| `view/renderer.ts` | exhaustive `never` switch (`drawEntity`) |
| `tools/offsetTool.ts` — `OFFSET_REFUSAL` | `Record<EntityType, string \| null>` |
| `test/entityDispatchCoverage.test.ts` | specimen per type |
| `test/transformEntityCoverage.test.ts` | specimen per type |
| `test/offsetRefusals.test.ts` | specimen per type |

Write the class itself before chasing these — several of them need it to exist.

`EntitySnapshot`'s union in `document.ts` is the one the compiler asks for
*indirectly*: the `snapshot()` arm will not typecheck until the variant is there.
Omit any field that has a default (the ellipse omits `angle` when it is zero) so
existing files re-save byte-identical — the merge driver depends on that.

## 2. The places nothing forces

None of these are compile errors and none have exhaustiveness. Each is a silent
failure of a different kind.

**Assume this list is SHORT.** It has been wrong three times: it was missing
`trimTool` and `extend` (#259, both new types invisible to them), and
`mirrorTool` (found auditing the curve work — three types unmirrorable). Each
time the doc was written from a real change and still failed to name a site that
same change had fallen through. So: before believing a type is done, **grep
every tool in `src/tools/` for one of the type names already in the union** and
see which files never mention any of them. That takes a minute and does not
depend on this list being complete.

- **`cam/loops.ts` → `collectClosedLoops`** — *if the type is a closed shape.*
  Miss it and the shape draws and never cuts. This is the worst one.
  `test/closedTypesAreMachinable.test.ts` exists to catch it and requires the new
  type to be classified as closed or open.
- **`core/transform.ts`** — four separate `instanceof` chains (`applyScale`,
  `applyRotate`, `applyFlipH`, `applyFlipV`). Missing one leaves the entity
  behind while the rest of the selection moves.
  `test/transformEntityCoverage.test.ts` catches all four.
- **`core/intersect.ts` → `primitives`** — has a `default` returning nothing, so
  a missing arm means no intersection snaps against the new type.
- **`input/snapping.ts`** — the body-snap pass, for "somewhere along this".
- **`ui/entityThumbnail.ts`** — reads raw JSON, so it cannot have a `never`
  switch. A document of only the new type otherwise has no thumbnail at all.
- **`io/rcamObjectNames.ts`** — the merge driver's human description. Guarded by
  `test/rcamObjectNames.test.ts`, which drives its list off the schema.
- **`tools/trimTool.ts` and `tools/extend.ts`** — both dispatch on `instanceof`
  and fall through to an **empty segment list**, and an empty list is not a
  neutral default in either. Trim's hit loop skips it; Extend's ray meets
  nothing. So a missing branch does not refuse the type, it makes the type
  **invisible**: no hover highlight, no message, and no use as a cutting edge or
  an extension target for anything else. `ellipse` and `polybezier` both shipped
  that way (#259) — and this section is where they should have been caught, in a
  doc written from the first of them. `test/trimExtendCoverage.test.ts` now
  drives every member of the union through both tools.
- **`tools/mirrorTool.ts`** — `mirrorEntity` is an `instanceof` chain returning
  `null` for anything it does not know, and `null` means "skipped" at the call
  site. It says so out loud, which is better than silence, but it still meant
  `ellipse`, `polybezier` AND `point` could not be mirrored at all (#267) — three types
  this very checklist was written to protect. `test/mirrorCoverage.test.ts` now
  drives every member of the union through it, and checks the result actually
  crossed the axis rather than merely being non-null.
- **`io/dxfExport.ts`, `io/svgExport.ts`** — and the matching importers, if the
  format has a native form. **Write a round-trip test**: export and import are
  separate code and can each look right while disagreeing. A sign flip on a
  rotation angle looks correct on both sides in isolation.

## 3. The `.rcam` format is four places, and it publishes

Every `$defs` is `additionalProperties: false`, so a new persisted field loads
and then fails the app's own validator. Update together:

1. [public/schema/rcam-v3.schema.json](../public/schema/rcam-v3.schema.json) — the
   `$defs` entry **and** the `entity.oneOf` list.
2. [docs/rcam-format-v3.md](rcam-format-v3.md) — the entity table.
   `test/rcam-schema.test.ts` compares it against the schema both ways.
3. `public/llms.txt` — only if it mentions the thing. It does not enumerate
   entity types today, so the ellipse needed no change here. Check, don't assume.
4. The kitchen-sink case in `test/rcam-schema.test.ts` — a shape that never
   appears there has no drift guard.

After CI passes on `main` this publishes to the public format mirror
automatically. Adding an entity type is a **published format change**.

## 4. Making it drawable

A row in the `TOOLS` registry ([src/tools/shortcuts.ts](../src/tools/shortcuts.ts))
carries the constructor, palette group, key, label, hint and Type-to-Draw flag —
everywhere derives from it. Adding one fires four guards, all of which want
updating rather than weakening:

- `test/toolReference.test.ts` — pinned palette order, and the help roster must
  describe every tool exactly once.
- `test/typeToDraw.test.ts` — a driver per Type-to-Draw tool.
- `e2e/tool-palette-order.e2e.ts` — the rendered strip.
- The help roster in `src/docs/helpContent.ts`.

Pick a free single key by checking `TOOL_SHORTCUTS`; most letters are taken, and
`x` is the construction toggle.

## 5. The UI ripples nothing forces

The compiler's nine sites (§1) get the type into the document. None of the
following is a compile error, none has an exhaustiveness guard, and each one
fails by looking fine.

**A grip that is not DRAWN is a grip that does not exist.** `renderer.drawHandles`
branches on type and otherwise falls back to drawing the entity's snap points —
so a new type gets *something*, which is worse than getting nothing, because the
selection looks handled. A polybezier under that fallback shows its knots and
none of its handles: the curve is selectable, hit-testable, saveable, and
impossible to re-shape, with no error anywhere.

**There are three point lists and they mean three different things.** Getting
this wrong is silent in both directions:

| List | Meaning | Read by |
|---|---|---|
| `dofPoints()` | solver variables; also the default grips | the solver, `SelectTool`'s grip hit-test |
| `pickablePoints()` | what may be constrained or dimensioned (defaults to `dofPoints`) | Ctrl+click, `DimensionTool`, `doc.pickPoint` |
| `dragOnlyPoints()` | grips that are neither | `SelectTool`'s grip hit-test |

Put a point in `pickablePoints` that the solver has no variable for and you get a
constraint that looks attached and never resolves. Put one in `dofPoints` whose
setter moves *another* point — as a smooth node's handles do — and you corrupt
the finite-difference Jacobian, which perturbs one variable at a time and assumes
the rest hold still. That is the whole reason `dragOnlyPoints` exists.

While you are there: the same file's comments may be lying about the type next
door. `BezierEntity` was documented as having "drag-only" handles that were
"never constraint targets" in its own comment, in the format guide and in the
schema — three copies, all false, because nothing enforced it. A one-line solver
probe settled it in a minute.

**A control that ticks and does nothing still ticks.** The polybezier's "Smooth
joints" checkbox set `smooth` on every node and called `reflowSmooth`, which
mirrors one handle onto the other *keeping the other's own length*. On a chain
drawn with plain clicks that length is zero, so the box ticked, the model
changed, nothing moved — and the handles could not be dragged out by hand
either, because they sit under the knot where the grip hit-test finds the knot
first. There was no way at all to curve a clicked chain. Every unit test passed;
the app said so in one click.

**A dialog field is not a text field.** From #244, same class:

- `<input>` strips newlines on assignment — HTML value sanitisation, no error.
  A multi-line value round-trips through the properties panel and comes back
  flattened. Use `<textarea>`.
- **Enter commits the dialog** unless the field is exempted. Every unit test for
  multi-line text passed while multi-line was reachable only by PASTE, because
  no unit test types.
- happy-dom reports hidden controls as visible, so a DOM test cannot tell you a
  new control is reachable. `e2e/unreachable-controls.e2e.ts` and a
  `boundingBox().width > 0` can.

The rule underneath all of it: **a unit test of a UI component tests the
component.** Only driving the app tests whether the app wires it up.

## 6. Scalars: freedom or parameter?

A scalar that no constraint reads is a **parameter**, not a degree of freedom —
except that declaring it in `dofScalars()` is what buys the ƒx formula channel.
Both are true, and the resolution already exists: `freeScalarKeys` in
`solver/solver.ts` returns `[]` for any type it does not name, so
`fixUndrivenScalars` pins every such scalar unless a binding drives it.

So declare them. The DOF count does not move — an ellipse with `rx`, `ry` and
`angle` declared still reports **2 free**, its centre. That was verified by
driving the app, not by reading the solver.

## 7. What to verify, in order

1. `npx tsc --noEmit` after the union edit — the free checklist.
2. The three coverage tests, which will red on the chains.
3. `test/closedTypesAreMachinable.test.ts` if the shape is closed.
4. A round-trip test per format you touched.
5. `npm run validate`, then `npm run test:e2e`.
6. **Drive it.** The ellipse's tessellation silently missed its own tolerance and
   a DXF file RapidCAM had just written re-imported as a 64-gon; the first was caught
   by asserting an area, the second by a round-trip test. Neither was visible
   from reading the code.
