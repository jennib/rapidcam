/**
 * Shared authoring kit for the bundled examples.
 *
 * The examples are not fixtures. They are the first thing a new user opens, the
 * canonical references the format mirror publishes, and — via `public/llms.txt` —
 * the corpus an LLM learns the format from. So they have to read like documents
 * somebody actually made: named parts, real layers, numbers a person would type.
 *
 * Three things here exist because the previous round of builders lacked them.
 *
 * **Deterministic ids.** `uniqueId` is timestamp+random, so re-running a builder
 * rewrote every id and produced a 34-line diff against its own committed output.
 * That made the builders unusable for maintenance, which is why ten examples had
 * none and all sixteen drifted. Ids here are SEMANTIC and file-scoped —
 * `ent-tag-body`, not `ent-mu0d1wtc-qlzpxc` and not `ent1`.
 *
 * Semantic is not a step back from `uniqueId`'s merge safety, for the reason
 * `model/ids.ts` already gives about polyline vertices: two branches minting the
 * same id for *the same physical thing* is not a collision to fix. `ent-tag-body`
 * means the tag body in every copy of this file. What `uniqueId` protects against
 * is two branches minting one id for DIFFERENT things, which a counter does and a
 * name does not. Note the committed examples used `ent1`, which is exactly the
 * counter shape `COUNTER_ID_RE` exists to catch — semantic ids fix that too.
 *
 * **A pure build.** Each builder exports an {@link Example} whose `build()` only
 * returns a document. Writing is somebody else's job, so the reproducibility guard
 * can call it without touching the filesystem.
 *
 * **One writer.** Everything goes out through {@link writeExample}, which round-trips
 * to canonical bytes. The old bolt-circle builder wrote `serializeDoc` output
 * directly and skipped that.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initBundledFonts } from "../src/core/fontManager";
import type { CADDocument, LayerDef } from "../src/model/document";
import type { Entity } from "../src/model/entities";

export { writeExample } from "./writeExample";

/**
 * Make the bundled fonts measurable outside the browser.
 *
 * The app loads them over `fetch("/fonts/…")`. A builder that skips this still
 * "works" — `TextEntity.bounds()` just falls back to a guess, and the text lands
 * somewhere slightly wrong in a file whose whole job is to be a reference. So
 * every builder placing text calls this first, and centring is then done against
 * the same glyphs the app will draw.
 */
let fontsReady: Promise<void> | null = null;
export function useBundledFonts(): Promise<void> {
  if (fontsReady) return fontsReady;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/fonts/")) {
      return new Response(new Uint8Array(readFileSync(join(process.cwd(), "public", url))));
    }
    return realFetch(input, init);
  }) as typeof fetch;
  fontsReady = initBundledFonts();
  return fontsReady;
}

/** A builder, as the runner and the reproducibility guard both consume it. */
export interface Example {
  /** Path relative to the repo root. */
  file: string;
  /** Document name — the title the welcome card and the tab show. */
  name: string;
  /** Async because anything with text must await {@link useBundledFonts} first. */
  build: () => CADDocument | Promise<CADDocument>;
}

/**
 * Add an entity under a Design Tree name.
 *
 * The name is the point. Every bundled example shipped with zero named entities,
 * so the tree read "Rectangle / Circle / Text" — the tool that drew it, not the
 * thing it is. A user names the parts of a drawing they intend to come back to,
 * and an LLM reading the corpus learns that `name` is for.
 *
 * Ids stay in the constructor call rather than moving here: `Entity.id` is
 * readonly, and passing it at construction is what the entity API already
 * supports.
 */
export function named<T extends Entity>(doc: CADDocument, entity: T, name: string): T {
  entity.name = name;
  return doc.add(entity) as T;
}

/**
 * Stamp a deterministic id on something a factory just minted.
 *
 * `makeConstraint` and `makeDimension` mint with `uniqueId` and take no id, which
 * is right for the app and is what made the builders non-reproducible: the
 * geometry came out identical and every constraint and dimension id churned, so
 * a rebuild was still a 30-line diff. Setting it here keeps the builders calling
 * the real factories — the alternative was widening two production signatures to
 * serve the examples, which is the tail wagging the dog and, per this repo's own
 * experience with optional parameters, a silent migration waiting to happen.
 */
export function withId<T extends { id: string }>(made: T, id: string): T {
  made.id = id;
  return made;
}

/** Same, for an entity that belongs on a named layer. */
export function onLayer<T extends Entity>(
  doc: CADDocument,
  entity: T,
  name: string,
  layerId: string,
): T {
  entity.layerId = layerId;
  return named(doc, entity, name);
}

/**
 * A layer with the defaults filled in.
 *
 * Every example shipped with exactly one layer called "Default", including the
 * laser jobs — where separating cut from engrave from score is how LightBurn,
 * the tool most of these users come from, expects the job to be organised. A
 * laser file with one layer is not a simplified file, it is a file that does not
 * show how the machine is driven.
 */
export function layer(id: string, name: string, color: string, extra: Partial<LayerDef> = {}) {
  return { id, name, color, visible: true, locked: false, ...extra } satisfies LayerDef;
}

/**
 * Write this example if its own file was the one invoked.
 *
 * Comparing `import.meta.url` to `process.argv[1]` by hand is a Windows trap —
 * `file://C:/…` (two slashes, from a naive template) never equals Node's
 * `file:///C:/…`, so the builder exits silently having written nothing, which
 * reads exactly like a builder that ran and had no work to do. Resolving both to
 * a plain path sidesteps the URL spelling entirely.
 */
export async function runIfMain(example: Example, moduleUrl: string): Promise<void> {
  const invoked = process.argv[1];
  if (!invoked) return;
  const self = resolve(fileURLToPath(moduleUrl));
  if (self !== resolve(invoked)) return;
  const { writeExample } = await import("./writeExample");
  writeExample(example.file, await example.build(), example.name);
  console.log(`Wrote ${example.file}`);
}

/** Layer colours, picked to stay distinguishable on the canvas's dark ground. */
export const LAYER_COLOR = {
  part: "#cdd2da",
  cut: "#ff6b6b",
  engrave: "#4dabf7",
  score: "#ffd43b",
  pocket: "#63e6be",
  construction: "#868e96",
  text: "#da77f2",
} as const;

/**
 * Give an already-constructed entity a deterministic id.
 *
 * `Entity.id` is readonly and is normally passed to the constructor — {@link named}
 * relies on that. This exists for the one case that cannot: geometry produced by
 * the model's OWN generators, where the point of the builder is to go through the
 * real path rather than to hand-place the result. A circular pattern's copies
 * come from `duplicate()` + `applyRotate`, exactly as the pattern dialog makes
 * them, and arrive carrying a fresh `uniqueId`.
 *
 * Re-constructing the copy from its geometry instead would work for a circle and
 * quietly stop being faithful the moment a pattern holds a polyline or a text.
 * So the copy is real and only its id is replaced.
 */
export function reid<T extends { id: string }>(entity: T, id: string): T {
  Object.defineProperty(entity, "id", { value: id, writable: false, configurable: true });
  return entity;
}

/**
 * Re-id everything a {@link runGenerator} call just minted, deterministically.
 *
 * A generated feature is the one case where a builder cannot choose its own ids:
 * the point is to go through the REAL generator path — the same
 * `runGenerator` the Insert dialog calls, so the example is a document the app
 * would actually produce — and that path mints `feat-…`, `grp-…` and `ent-…`
 * with `uniqueId`. Re-running the builder would then churn every one of them.
 *
 * Entities are named by their generator KEY where they have one (`Sketch.key()`),
 * which is the id the generator itself considers stable across a parameter edit,
 * and by emit index otherwise. Keying is what lets a regenerate pair old geometry
 * with new, so an example whose keyed ids are meaningful survives a parameter
 * edit with its CAM operations still pointing at the right shapes.
 *
 * Everything that refers to an id is rewritten with it: the group's member list,
 * the feature's `keyIds` map, and any operation already built from the feature's
 * suggested ops. Constraints and dimensions are rewritten too, so this is safe to
 * call before or after they are added.
 */
export function reidGeneratedFeature(
  doc: CADDocument,
  result: {
    feature: { id: string; keyIds?: Record<string, string> };
    group: { id: string; entityIds: string[] };
  },
  prefix: string,
  /**
   * Layer ids present BEFORE the generator ran. A generator declaring a layer
   * (`Sketch.layer()`) mints its id with `uniqueId` too, and that one is easy to
   * miss: the geometry ids stop churning, the file looks stable, and every
   * entity's `layerId` keeps moving. Passing the before-set is what makes the
   * new layer identifiable without guessing from the shape of an id.
   */
  layersBefore?: ReadonlySet<string>,
): void {
  const { feature, group } = result;

  if (layersBefore) {
    for (const l of doc.layers) {
      if (layersBefore.has(l.id)) continue;
      const old = l.id;
      l.id = `layer-${l.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")}`;
      for (const e of doc.entities) if (e.layerId === old) e.layerId = l.id;
      if (doc.activeLayerId === old) doc.activeLayerId = l.id;
    }
  }
  const keyOf = new Map<string, string>();
  for (const [key, id] of Object.entries(feature.keyIds ?? {})) keyOf.set(id, key);

  const rename = new Map<string, string>();
  group.entityIds.forEach((old, i) => {
    rename.set(old, `ent-${prefix}-${keyOf.get(old) ?? i}`);
  });

  for (const e of doc.entities) {
    const next = rename.get(e.id);
    if (next) reid(e, next);
  }
  group.entityIds = group.entityIds.map((id) => rename.get(id) ?? id);
  if (feature.keyIds) {
    feature.keyIds = Object.fromEntries(
      Object.entries(feature.keyIds).map(([k, v]) => [k, rename.get(v) ?? v]),
    );
  }
  for (const op of doc.operations) {
    op.entityIds = op.entityIds.map((id) => rename.get(id) ?? id);
  }
  for (const c of doc.constraints) {
    for (const p of c.points ?? []) p.entityId = rename.get(p.entityId) ?? p.entityId;
    if (c.entities) c.entities = c.entities.map((id) => rename.get(id) ?? id);
  }
  for (const d of doc.dimensions) {
    for (const p of d.points ?? []) p.entityId = rename.get(p.entityId) ?? p.entityId;
    if (d.entities) d.entities = d.entities.map((id) => rename.get(id) ?? id);
  }

  // `runGenerator` pushes these very objects onto the document, so assigning
  // here renames them in place — no lookup needed. `groupId` is re-pointed
  // explicitly because it is a copy of the old string, not a reference.
  const oldGroupId = group.id;
  group.id = `grp-${prefix}`;
  feature.id = `feat-${prefix}`;
  for (const f of doc.features) {
    if (f.groupId === oldGroupId) f.groupId = group.id;
  }
  for (const g of doc.groups) {
    if (g.parentGroupId === oldGroupId) g.parentGroupId = group.id;
  }
}
