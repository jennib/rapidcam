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

import {
  checkDialect,
  POST_HOOKS,
  type PostDialect,
  PostDialectError,
  type PostHook,
  type PostHookFn,
} from "../cam/postprocessors/dialect";

/**
 * The plugin API version this build of RapidCAM runs. 1: part generators.
 * 2: post-processors as well (`posts`), which a plugin must ask for with `api: 2`.
 */
export const PLUGIN_API_VERSION = 2;

/** One generator a plugin adds, as the app lists it. */
export interface GeneratorMeta {
  /** Unique within the plugin. */
  id: string;
  name: string;
  description: string;
  placement: "centre" | "stock";
}

/** One post-processor a plugin adds, as the app lists and runs it. */
export interface PostMeta {
  /** Unique within the plugin. */
  id: string;
  /** The controller's name in Machine Settings: "Mach3 / UCCNC". */
  name: string;
  description: string;
  /** Checked, with every default filled in. */
  dialect: PostDialect;
  /** The hooks the post brings, by name. Their code stays in the sandbox. */
  hooks: PostHook[];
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
  /** Post-processors (API 2). Absent on a plugin that adds none. */
  posts?: PostMeta[];
}

/** A checked definition: the manifest plus each generator's `build` and each post's hooks. */
export interface PluginDefinition {
  manifest: PluginManifest;
  builds: Map<string, (s: unknown) => unknown>;
  hooks: Map<string, Partial<Record<PostHook, PostHookFn>>>;
}

export class PluginDefinitionError extends Error {}

/** Reverse-DNS-ish: `acme.star-plate`. Also safe inside a `plugin:` generator id. */
export const PLUGIN_ID = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
/** Kebab-case: `star`, `dovetail-box`. */
export const GENERATOR_ID = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

const MAX_GENERATORS = 50;
const MAX_POSTS = 10;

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
  if (typeof api !== "number" || !Number.isInteger(api) || api < 1) fail("api must be 1 or 2");
  if ((api as number) > PLUGIN_API_VERSION) {
    fail(`this plugin needs plugin API ${api}; this RapidCAM runs API ${PLUGIN_API_VERSION}`);
  }
  const hasPosts = o.posts !== undefined;
  if (hasPosts && (api as number) < 2) fail("a plugin with posts needs api: 2");
  if (o.generators !== undefined && !Array.isArray(o.generators)) fail("generators must be an array");
  if (hasPosts && (!Array.isArray(o.posts) || o.posts.length === 0)) fail("posts must be a non-empty array");
  const gens = (o.generators ?? []) as unknown[];
  if (gens.length === 0 && !hasPosts) fail("generators must be a non-empty array");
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
  if (hasPosts) manifest.posts = checkPosts(o.posts as unknown[]);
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

/** Kebab-case, like a generator's. */
const POST_ID = GENERATOR_ID;

/** Check a manifest's `posts`: each in its manifest shape (`dialect` + hook names). */
function checkPosts(posts: unknown[]): PostMeta[] {
  if (posts.length > MAX_POSTS) fail(`at most ${MAX_POSTS} posts per plugin`);
  const seen = new Set<string>();
  return posts.map((p, i): PostMeta => {
    if (typeof p !== "object" || p === null) fail(`posts[${i}] must be an object`);
    const po = p as Record<string, unknown>;
    const pid = text(po.id, `posts[${i}].id`, 64, true)!;
    if (!POST_ID.test(pid)) fail(`post id "${pid}" must be lower-case letters, digits and "-", like "mach3"`);
    if (seen.has(pid)) fail(`two posts have the id "${pid}"`);
    seen.add(pid);
    if (typeof po.dialect !== "object" || po.dialect === null) fail(`post "${pid}" has no dialect`);
    let dialect: PostDialect | null = null;
    try {
      dialect = checkDialect(po.dialect as Record<string, unknown>, `post "${pid}"`);
    } catch (e) {
      if (e instanceof PostDialectError) fail(e.message);
      throw e;
    }
    const hooks = po.hooks ?? [];
    if (!Array.isArray(hooks) || hooks.some((h) => !(POST_HOOKS as readonly unknown[]).includes(h))) {
      fail(`post "${pid}": hooks must name hooks from ${POST_HOOKS.join(", ")}`);
    }
    return {
      id: pid,
      name: text(po.name, `post "${pid}" name`, 80, true)!,
      description: text(po.description, `post "${pid}" description`, 200, true)!,
      dialect: dialect!,
      hooks: [...new Set(hooks as PostHook[])],
    };
  });
}

/** The fields of a declared post that make its dialect. */
const DIALECT_KEYS = [
  "extension",
  "decimals",
  "trailingZeros",
  "leadingZero",
  "wordSpacing",
  "comments",
  "lineNumbers",
  "modalMotion",
  "toolChanger",
  "blocks",
];
const POST_KEYS = new Set(["id", "name", "description", "hooks", ...DIALECT_KEYS]);

/**
 * A post as a plugin declares it (dialect fields beside `hooks: { rapid() {...} }`),
 * in its manifest shape, with the hook functions kept apart.
 */
function splitPost(
  p: unknown,
  i: number,
): { meta: Record<string, unknown>; fns: Partial<Record<PostHook, PostHookFn>> } {
  if (typeof p !== "object" || p === null) fail(`posts[${i}] must be an object`);
  const po = p as Record<string, unknown>;
  for (const k of Object.keys(po)) {
    if (!POST_KEYS.has(k)) fail(`posts[${i}] has "${k}", which a post does not take`);
  }
  const dialect: Record<string, unknown> = {};
  for (const k of DIALECT_KEYS) if (po[k] !== undefined) dialect[k] = po[k];
  const fns: Partial<Record<PostHook, PostHookFn>> = {};
  if (po.hooks !== undefined) {
    if (typeof po.hooks !== "object" || po.hooks === null || Array.isArray(po.hooks)) {
      fail(`posts[${i}].hooks must be an object of functions`);
    }
    for (const [k, v] of Object.entries(po.hooks as Record<string, unknown>)) {
      if (!(POST_HOOKS as readonly string[]).includes(k)) {
        fail(`posts[${i}] has a hook "${k}"; hooks are ${POST_HOOKS.join(", ")}`);
      }
      if (typeof v !== "function") fail(`posts[${i}] hook "${k}" must be a function`);
      fns[k as PostHook] = v as PostHookFn;
    }
  }
  return {
    meta: { id: po.id, name: po.name, description: po.description, dialect, hooks: Object.keys(fns) },
    fns,
  };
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
  const declared = raw as Record<string, unknown> | null;
  const split =
    declared && typeof declared === "object" && Array.isArray(declared.posts)
      ? (declared.posts as unknown[]).map(splitPost)
      : null;
  const manifest = checkManifest(split ? { ...declared, posts: split.map((p) => p.meta) } : raw);
  const hooks = new Map<string, Partial<Record<PostHook, PostHookFn>>>();
  split?.forEach((p, i) => {
    hooks.set(manifest.posts![i].id, p.fns);
  });
  const builds = new Map<string, (s: unknown) => unknown>();
  const gens = (raw as { generators?: Record<string, unknown>[] }).generators ?? [];
  gens.forEach((g, i) => {
    if (typeof g.build !== "function")
      fail(`generator "${manifest.generators[i].id}" has no build(s) function`);
    builds.set(manifest.generators[i].id, g.build as (s: unknown) => unknown);
  });
  return { manifest, builds, hooks };
}

/** The id a plugin generator is registered and saved under: `plugin:<plugin>/<generator>`. */
export function pluginGeneratorId(pluginId: string, generatorId: string): string {
  return `plugin:${pluginId}/${generatorId}`;
}

/** The id a plugin post is stored under in Machine Settings: `plugin:<plugin>/<post>`. */
export function pluginPostId(pluginId: string, postId: string): string {
  return `plugin:${pluginId}/${postId}`;
}

/** The plugin id inside a `plugin:` generator id, or null for a built-in generator. */
export function pluginIdOf(generatorId: string): string | null {
  const m = /^plugin:([^/]+)\//.exec(generatorId);
  return m ? m[1] : null;
}
