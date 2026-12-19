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
import { COMMAND_LIMITS, isSelectionType, SELECTION_TYPES, type SelectionType } from "./selectionData";

/**
 * The plugin API version this build of RapidCAM runs. 1: part generators.
 * 2: post-processors as well (`posts`), which a plugin must ask for with `api: 2`.
 * 3: tool library importers (`toolImporters`), asked for with `api: 3`.
 * 4: selection commands (`commands`), asked for with `api: 4`.
 */
export const PLUGIN_API_VERSION = 4;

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

/** One tool library importer a plugin adds (API 3). Its `read` stays in the sandbox. */
export interface ToolImporterMeta {
  /** Unique within the plugin. */
  id: string;
  /** What the file is: "Vectric tool database". */
  name: string;
  description: string;
  /** File extensions it reads, lower case, without the dot: `["vtdb"]`. */
  extensions: string[];
}

/** One number a command asks for before it runs (API 4). */
export interface CommandParam {
  /** The key in the `params` object `run` is given: letters, digits and _. */
  name: string;
  label: string;
  default: number;
  min?: number;
  max?: number;
  /** Whole numbers only. */
  int?: boolean;
  /** "len": a length in mm, shown and typed in the user's units. */
  unit?: "len";
}

/** One selection command a plugin adds (API 4). Its `run` stays in the sandbox. */
export interface CommandMeta {
  /** Unique within the plugin. */
  id: string;
  name: string;
  description: string;
  /** The shape types it reads. It is offered only when the selection has one. */
  accepts: SelectionType[];
  params: CommandParam[];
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
  /** Tool library importers (API 3). Absent on a plugin that adds none. */
  toolImporters?: ToolImporterMeta[];
  /** Selection commands (API 4). Absent on a plugin that adds none. */
  commands?: CommandMeta[];
}

/** A checked definition: the manifest plus each generator's `build` and each post's hooks. */
export interface PluginDefinition {
  manifest: PluginManifest;
  builds: Map<string, (s: unknown) => unknown>;
  hooks: Map<string, Partial<Record<PostHook, PostHookFn>>>;
  /** Each tool importer's `read(bytes, file)`, by importer id. */
  readers: Map<string, ToolReadFn>;
  /** Each command's `run(sel, out, params)`, by command id. */
  commands: Map<string, CommandRunFn>;
}

/** A selection command's `run`: the selection, the edit recorder and its parameter values. */
export type CommandRunFn = (sel: unknown, out: unknown, params: unknown) => unknown;

/** A tool importer's `read`: the file's bytes and name in, plain tool records out. */
export type ToolReadFn = (bytes: Uint8Array, file: { name: string; size: number }) => unknown;

export class PluginDefinitionError extends Error {}

/** Reverse-DNS-ish: `acme.star-plate`. Also safe inside a `plugin:` generator id. */
export const PLUGIN_ID = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
/** Kebab-case: `star`, `dovetail-box`. */
export const GENERATOR_ID = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

const MAX_GENERATORS = 50;
const MAX_POSTS = 10;
const MAX_IMPORTERS = 10;
/** A file extension an importer may claim: short, lower-case letters and digits. */
export const IMPORT_EXTENSION = /^[a-z0-9]{1,10}$/;
/** Extensions RapidCAM reads itself: a plugin cannot take them over. */
const RESERVED_EXTENSIONS = new Set(["tools", "json", "rcam"]);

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
  if (typeof api !== "number" || !Number.isInteger(api) || api < 1) {
    fail(`api must be a whole number from 1 to ${PLUGIN_API_VERSION}`);
  }
  if ((api as number) > PLUGIN_API_VERSION) {
    fail(`this plugin needs plugin API ${api}; this RapidCAM runs API ${PLUGIN_API_VERSION}`);
  }
  const hasPosts = o.posts !== undefined;
  if (hasPosts && (api as number) < 2) fail("a plugin with posts needs api: 2");
  const hasImporters = o.toolImporters !== undefined;
  if (hasImporters && (api as number) < 3) fail("a plugin with toolImporters needs api: 3");
  if (hasImporters && (!Array.isArray(o.toolImporters) || o.toolImporters.length === 0)) {
    fail("toolImporters must be a non-empty array");
  }
  const hasCommands = o.commands !== undefined;
  if (hasCommands && (api as number) < 4) fail("a plugin with commands needs api: 4");
  if (hasCommands && (!Array.isArray(o.commands) || o.commands.length === 0)) {
    fail("commands must be a non-empty array");
  }
  if (o.generators !== undefined && !Array.isArray(o.generators)) fail("generators must be an array");
  if (hasPosts && (!Array.isArray(o.posts) || o.posts.length === 0)) fail("posts must be a non-empty array");
  const gens = (o.generators ?? []) as unknown[];
  if (gens.length === 0 && !hasPosts && !hasImporters && !hasCommands) {
    fail("generators must be a non-empty array");
  }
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
  if (hasImporters) manifest.toolImporters = checkImporters(o.toolImporters as unknown[]);
  if (hasCommands) manifest.commands = checkCommands(o.commands as unknown[]);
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

/** Same rule as a generator param's name. */
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function finite(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${what} must be a finite number`);
  return v as number;
}

function checkParams(raw: unknown, cid: string): CommandParam[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(`command "${cid}": params must be an array`);
  const list = raw as unknown[];
  if (list.length > COMMAND_LIMITS.params) fail(`command "${cid}": at most ${COMMAND_LIMITS.params} params`);
  const seen = new Set<string>();
  return list.map((p, i): CommandParam => {
    if (typeof p !== "object" || p === null) fail(`command "${cid}": params[${i}] must be an object`);
    const po = p as Record<string, unknown>;
    const name = text(po.name, `command "${cid}" params[${i}].name`, 64, true)!;
    if (!PARAM_NAME.test(name)) fail(`command "${cid}": param name "${name}" must be letters, digits and _`);
    if (seen.has(name)) fail(`command "${cid}": two params are called "${name}"`);
    seen.add(name);
    const what = `command "${cid}" param "${name}"`;
    const out: CommandParam = {
      name,
      label: text(po.label, `${what} label`, 80, true)!,
      default: finite(po.default, `${what} default`),
    };
    if (po.min !== undefined) out.min = finite(po.min, `${what} min`);
    if (po.max !== undefined) out.max = finite(po.max, `${what} max`);
    if (po.int !== undefined && po.int !== false) {
      if (po.int !== true) fail(`${what}: int must be true or false`);
      out.int = true;
    }
    if (po.unit !== undefined) {
      if (po.unit !== "len") fail(`${what}: unit must be "len" or absent`);
      out.unit = "len";
    }
    if (out.min !== undefined && out.max !== undefined && out.min > out.max) fail(`${what}: min is above max`);
    if ((out.min !== undefined && out.default < out.min) || (out.max !== undefined && out.default > out.max)) {
      fail(`${what}: default ${out.default} is outside min..max`);
    }
    if (out.int && !Number.isInteger(out.default)) fail(`${what}: default must be a whole number`);
    return out;
  });
}

/** Check a manifest's `commands`: ids, names, the shape types each reads, its params. */
function checkCommands(commands: unknown[]): CommandMeta[] {
  if (commands.length > COMMAND_LIMITS.commands) fail(`at most ${COMMAND_LIMITS.commands} commands per plugin`);
  const seen = new Set<string>();
  return commands.map((c, i): CommandMeta => {
    if (typeof c !== "object" || c === null) fail(`commands[${i}] must be an object`);
    const co = c as Record<string, unknown>;
    const cid = text(co.id, `commands[${i}].id`, 64, true)!;
    if (!GENERATOR_ID.test(cid)) {
      fail(`command id "${cid}" must be lower-case letters, digits and "-", like "simplify"`);
    }
    if (seen.has(cid)) fail(`two commands have the id "${cid}"`);
    seen.add(cid);
    let accepts: SelectionType[] = [...SELECTION_TYPES];
    if (co.accepts !== undefined) {
      if (!Array.isArray(co.accepts) || co.accepts.length === 0) {
        fail(`command "${cid}": accepts must be a non-empty list of shape types`);
      }
      for (const a of co.accepts as unknown[]) {
        if (!isSelectionType(a)) {
          fail(`command "${cid}": accepts has ${JSON.stringify(a)}; shape types are ${SELECTION_TYPES.join(", ")}`);
        }
      }
      // In the canonical order, once each.
      accepts = SELECTION_TYPES.filter((t) => (co.accepts as unknown[]).includes(t));
    }
    return {
      id: cid,
      name: text(co.name, `command "${cid}" name`, 80, true)!,
      description: text(co.description, `command "${cid}" description`, 200, true)!,
      accepts,
      params: checkParams(co.params, cid),
    };
  });
}

/** Check a manifest's `toolImporters`: ids, names and the extensions each reads. */
function checkImporters(importers: unknown[]): ToolImporterMeta[] {
  if (importers.length > MAX_IMPORTERS) fail(`at most ${MAX_IMPORTERS} tool importers per plugin`);
  const seen = new Set<string>();
  return importers.map((r, i): ToolImporterMeta => {
    if (typeof r !== "object" || r === null) fail(`toolImporters[${i}] must be an object`);
    const ro = r as Record<string, unknown>;
    const rid = text(ro.id, `toolImporters[${i}].id`, 64, true)!;
    if (!GENERATOR_ID.test(rid)) {
      fail(`tool importer id "${rid}" must be lower-case letters, digits and "-", like "vtdb"`);
    }
    if (seen.has(rid)) fail(`two tool importers have the id "${rid}"`);
    seen.add(rid);
    const exts = ro.extensions;
    if (!Array.isArray(exts) || exts.length === 0 || exts.length > 10) {
      fail(`tool importer "${rid}": extensions must be a list of 1 to 10 file extensions, like ["vtdb"]`);
    }
    const extensions = [
      ...new Set(
        (exts as unknown[]).map((e) => {
          const x = typeof e === "string" ? e.trim().replace(/^\./, "").toLowerCase() : "";
          if (!IMPORT_EXTENSION.test(x)) {
            fail(`tool importer "${rid}": extension ${JSON.stringify(e)} must be letters and digits, like "vtdb"`);
          }
          if (RESERVED_EXTENSIONS.has(x)) fail(`tool importer "${rid}": .${x} files are read by RapidCAM itself`);
          return x;
        }),
      ),
    ];
    return {
      id: rid,
      name: text(ro.name, `tool importer "${rid}" name`, 80, true)!,
      description: text(ro.description, `tool importer "${rid}" description`, 200, true)!,
      extensions,
    };
  });
}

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
  const readers = new Map<string, ToolReadFn>();
  const importers = (raw as { toolImporters?: Record<string, unknown>[] }).toolImporters ?? [];
  importers.forEach((r, i) => {
    if (typeof r.read !== "function") {
      fail(`tool importer "${manifest.toolImporters![i].id}" has no read(bytes, file) function`);
    }
    readers.set(manifest.toolImporters![i].id, r.read as ToolReadFn);
  });
  const commands = new Map<string, CommandRunFn>();
  const cmds = (raw as { commands?: Record<string, unknown>[] }).commands ?? [];
  cmds.forEach((c, i) => {
    if (typeof c.run !== "function") {
      fail(`command "${manifest.commands![i].id}" has no run(sel, out, params) function`);
    }
    commands.set(manifest.commands![i].id, c.run as CommandRunFn);
  });
  return { manifest, builds, hooks, readers, commands };
}

/** The id a plugin generator is registered and saved under: `plugin:<plugin>/<generator>`. */
export function pluginGeneratorId(pluginId: string, generatorId: string): string {
  return `plugin:${pluginId}/${generatorId}`;
}

/** The id a plugin post is stored under in Machine Settings: `plugin:<plugin>/<post>`. */
export function pluginPostId(pluginId: string, postId: string): string {
  return `plugin:${pluginId}/${postId}`;
}

/** The id a plugin command is registered under: `plugin:<plugin>/<command>`. */
export function pluginCommandId(pluginId: string, commandId: string): string {
  return `plugin:${pluginId}/${commandId}`;
}

/** The plugin id inside a `plugin:` generator id, or null for a built-in generator. */
export function pluginIdOf(generatorId: string): string | null {
  const m = /^plugin:([^/]+)\//.exec(generatorId);
  return m ? m[1] : null;
}
