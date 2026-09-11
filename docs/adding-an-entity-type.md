# Adding an entity type

Written from actually doing it — `ellipse`, #243. The counts and the order below
are what that change cost, not an estimate.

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

## 5. Scalars: freedom or parameter?

A scalar that no constraint reads is a **parameter**, not a degree of freedom —
except that declaring it in `dofScalars()` is what buys the ƒx formula channel.
Both are true, and the resolution already exists: `freeScalarKeys` in
`solver/solver.ts` returns `[]` for any type it does not name, so
`fixUndrivenScalars` pins every such scalar unless a binding drives it.

So declare them. The DOF count does not move — an ellipse with `rx`, `ry` and
`angle` declared still reports **2 free**, its centre. That was verified by
driving the app, not by reading the solver.

## 6. What to verify, in order

1. `npx tsc --noEmit` after the union edit — the free checklist.
2. The three coverage tests, which will red on the chains.
3. `test/closedTypesAreMachinable.test.ts` if the shape is closed.
4. A round-trip test per format you touched.
5. `npm run validate`, then `npm run test:e2e`.
6. **Drive it.** The ellipse's tessellation silently missed its own tolerance and
   a DXF file rcam had just written re-imported as a 64-gon; the first was caught
   by asserting an area, the second by a round-trip test. Neither was visible
   from reading the code.
