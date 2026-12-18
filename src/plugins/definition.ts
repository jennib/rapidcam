/**
 * What a plugin file declares, and the check that it declared it properly.
 *
 * A plugin is one JavaScript file that calls `definePlugin({...})` exactly once:
 *
 * ```js
 * definePlugin({
 *   id: "acme.star-plate",
 *   name: "Star plate",
 *   version: "1.0.0",
 *   generators: [{
 *     id: "star",
 *     name: "Star",
 *     description: "A star-shaped plate",
 *     build(s) { … return [handle]; },
 *   }],
 * });
 * ```
 *
 * The check runs inside the sandbox (to report problems with the plugin's own
 * line numbers to hand) and in Node (the CLI check). Its result — the
 * {@link PluginManifest} — is plain data and is checked again by the app before
 * anything is registered, because it crossed out of the sandbox.
 */

/** The plugin API version this build of RapidCAM runs. */
export const PLUGIN_API_VERSION = 1;

/** One generator a plugin adds, as the app lists it. */
export interface GeneratorMeta {
  /** Unique within the plugin. */
  id: string;
  name: string;
  description: string;
  placement: "centre" | "stock";
}

/** A plugin as the app knows it without running it. */
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  /**
   * The GitHub repository the plugin is published from, `owner/name`. With it,
   * the app can offer the plugin's newer releases (src/plugins/updates.ts).
   */
  repository?: string;
  generators: GeneratorMeta[];
}

/** A checked definition: the manifest plus each generator's `build`. */
export interface PluginDefinition {
  manifest: PluginManifest;
  builds: Map<string, (s: unknown) => unknown>;
}

export class PluginDefinitionError extends Error {}

/** Reverse-DNS-ish: `acme.star-plate`. Also safe inside a `plugin:` generator id. */
export const PLUGIN_ID = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
/** Kebab-case: `star`, `dovetail-box`. */
export const GENERATOR_ID = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

const MAX_GENERATORS = 50;

/** A GitHub `owner/name`: what github.com itself allows in each half. */
export const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

const fail = (msg: string): never => {
  throw new PluginDefinitionError(msg);
};

function text(v: unknown, what: string, max: number, required: boolean): string | undefined {
  if (v === undefined || v === null) {
    if (required) fail(`${what} is required`);
    return undefined;
  }
  if (typeof v !== "string" || v.trim() === "") fail(`${what} must be a non-empty string`);
  const s = (v as string).trim();
  if (s.length > max) fail(`${what} is longer than ${max} characters`);
  return s;
}

/**
 * Check the plain-data half of a plugin: what the app stores, lists and shows.
 * Used on the manifest the sandbox posts back, and by {@link checkDefinition}.
 */
export function checkManifest(raw: unknown): PluginManifest {
  if (typeof raw !== "object" || raw === null) fail("the plugin definition must be an object");
  const o = raw as Record<string, unknown>;
  const id = text(o.id, "id", 64, true)!;
  if (!PLUGIN_ID.test(id)) {
    fail(`id "${id}" must be lower-case letters, digits, "-" and ".", like "acme.star-plate"`);
  }
  const api = o.api ?? PLUGIN_API_VERSION;
  if (typeof api !== "number" || !Number.isInteger(api) || api < 1) fail("api must be 1");
  if ((api as number) > PLUGIN_API_VERSION) {
    fail(`this plugin needs plugin API ${api}; this RapidCAM runs API ${PLUGIN_API_VERSION}`);
  }
  if (!Array.isArray(o.generators) || o.generators.length === 0) {
    fail("generators must be a non-empty array");
  }
  const gens = o.generators as unknown[];
  if (gens.length > MAX_GENERATORS) fail(`at most ${MAX_GENERATORS} generators per plugin`);
  const seen = new Set<string>();
  const generators = gens.map((g, i): GeneratorMeta => {
    if (typeof g !== "object" || g === null) fail(`generators[${i}] must be an object`);
    const go = g as Record<string, unknown>;
    const gid = text(go.id, `generators[${i}].id`, 64, true)!;
    if (!GENERATOR_ID.test(gid)) {
      fail(`generator id "${gid}" must be lower-case letters, digits and "-", like "star-plate"`);
    }
    if (seen.has(gid)) fail(`two generators have the id "${gid}"`);
    seen.add(gid);
    const placement = go.placement ?? "centre";
    if (placement !== "centre" && placement !== "stock") {
      fail(`generator "${gid}": placement must be "centre" or "stock"`);
    }
    return {
      id: gid,
      name: text(go.name, `generator "${gid}" name`, 80, true)!,
      description: text(go.description, `generator "${gid}" description`, 200, true)!,
      placement: placement as GeneratorMeta["placement"],
    };
  });
  const manifest: PluginManifest = {
    id,
    name: text(o.name, "name", 80, true)!,
    version: text(o.version, "version", 32, true)!,
    generators,
  };
  const author = text(o.author, "author", 120, false);
  if (author) manifest.author = author;
  const description = text(o.description, "description", 500, false);
  if (description) manifest.description = description;
  const repository = text(o.repository, "repository", 141, false);
  if (repository) {
    if (!REPOSITORY.test(repository) || /^\.+$/.test(repository.split("/")[1])) {
      fail(`repository "${repository}" must be a GitHub repository as owner/name, like "acme/star-plate"`);
    }
    manifest.repository = repository;
  }
  return manifest;
}

/**
 * Check what a plugin passed to `definePlugin`. `calls` is every argument it
 * was called with — exactly one is required, so a file that defines nothing, or
 * two plugins at once, is refused with a message saying which.
 */
export function checkDefinition(calls: readonly unknown[]): PluginDefinition {
  if (calls.length === 0) fail("the file never calls definePlugin({...})");
  if (calls.length > 1) fail("the file calls definePlugin more than once");
  const raw = calls[0];
  const manifest = checkManifest(raw);
  const builds = new Map<string, (s: unknown) => unknown>();
  const gens = (raw as { generators: Record<string, unknown>[] }).generators;
  gens.forEach((g, i) => {
    if (typeof g.build !== "function")
      fail(`generator "${manifest.generators[i].id}" has no build(s) function`);
    builds.set(manifest.generators[i].id, g.build as (s: unknown) => unknown);
  });
  return { manifest, builds };
}

/** The id a plugin generator is registered and saved under: `plugin:<plugin>/<generator>`. */
export function pluginGeneratorId(pluginId: string, generatorId: string): string {
  return `plugin:${pluginId}/${generatorId}`;
}

/** The plugin id inside a `plugin:` generator id, or null for a built-in generator. */
export function pluginIdOf(generatorId: string): string | null {
  const m = /^plugin:([^/]+)\//.exec(generatorId);
  return m ? m[1] : null;
}
