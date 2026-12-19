/**
 * The controllers RapidCAM writes programs for, as the person picks them: one table
 * the Machine Settings dropdown, the first-export question and the export screen all
 * read, so the three cannot list different machines.
 *
 * Deliberately free of the generators, so the UI and `core/prefs` can import it
 * without pulling `cam/gcode.ts` into their bundles.
 */

import type { PostDialect } from "./dialect";

/** A mill controller, as offered in a dropdown. */
export interface MillController {
  id: string;
  label: string;
}

/**
 * A mill controller a post plugin adds (plugin API 2). Registered by the plugin
 * manager while the plugin is installed; its id is `plugin:<plugin>/<post>`.
 */
export interface PluginController extends MillController {
  /** The post's own name, for the top bar: "Mach3 / UCCNC". */
  shortName: string;
  pluginId: string;
  postId: string;
  /** The plugin's version, written into the program's header. */
  version: string;
  dialect: PostDialect;
  /** The post has hooks, so printing it needs the plugin's sandbox worker. */
  hasHooks: boolean;
}

const pluginControllers = new Map<string, PluginController>();

export function registerPluginController(c: PluginController): void {
  pluginControllers.set(c.id, c);
}

export function unregisterPluginController(id: string): void {
  pluginControllers.delete(id);
}

/** The plugin post for a controller id, or null when it is not one (or is not installed). */
export function findPluginController(id: string): PluginController | null {
  return pluginControllers.get(id) ?? null;
}

/** Whether a controller id names a plugin post, installed or not. */
export function isPluginPost(id: string): boolean {
  return id.startsWith("plugin:");
}

/**
 * Every mill controller to offer: the built-ins, then each installed post plugin's,
 * labelled as a plugin so nobody mistakes one for RapidCAM's own.
 */
export function millControllers(pluginLabel: (name: string) => string = (name) => name): MillController[] {
  return [
    ...MILL_CONTROLLERS,
    ...[...pluginControllers.values()].map((c) => ({ id: c.id, label: pluginLabel(c.label) })),
  ];
}

/** Mill controllers, in dropdown order. `id` is what `getPostProcessor` resolves. */
export const MILL_CONTROLLERS: readonly MillController[] = [
  { id: "grbl", label: "GRBL / grblHAL / FluidNC" },
  { id: "linuxcnc", label: "LinuxCNC" },
  { id: "smoothie", label: "Smoothieware" },
];

/**
 * The mill controller a program is written for until the person says otherwise.
 *
 * GRBL, because its output is the one that runs everywhere. The GRBL post and the
 * LinuxCNC post differ in one thing: a curve engraving is a `G5` spline in LinuxCNC's
 * and short straight moves in GRBL's. LinuxCNC runs the straight moves; a GRBL
 * controller stops at the first `G5` with `error:20`. So a wrong GRBL default costs a
 * LinuxCNC owner a longer file, and a wrong LinuxCNC default stops a GRBL owner's job
 * mid-cut. This was `linuxcnc` until 2026-12.
 */
export const DEFAULT_MILL_POST = "grbl";

/**
 * Short names for the top bar, by post id, for both heads. Mill and laser share the
 * id `smoothie`, which is the same controller either way.
 * `test/machineSetup.test.ts` holds this to every id the two dropdowns offer.
 */
const SHORT_NAMES: Record<string, string> = {
  grbl: "GRBL",
  linuxcnc: "LinuxCNC",
  smoothie: "Smoothieware",
  "grbl-dynamic": "GRBL",
  "grbl-constant": "GRBL",
  marlin: "Marlin",
  "linuxcnc-laser": "LinuxCNC",
  ruida: "Ruida",
};

/** The controller's name as the top bar shows it, e.g. "GRBL". */
export function controllerShortName(id: string): string {
  return SHORT_NAMES[id] ?? pluginControllers.get(id)?.shortName ?? id;
}

/**
 * Whether this post writes for LinuxCNC. A LinuxCNC machine runs programs from its own
 * screen, never from gSender, ncSender or RapidCAM's USB streamer, which all drive
 * GRBL-family controllers; so a LinuxCNC program on its way to one of them is almost
 * always the wrong controller setting, not a choice. Narrower than "not GRBL" on
 * purpose: the USB streamer also talks to Marlin, and Smoothieware takes a streamed
 * program too.
 */
export function isLinuxcncPost(id: string): boolean {
  return id === "linuxcnc" || id === "linuxcnc-laser";
}

/** The GRBL post for a head: what the send check offers to switch to. */
export function grblPostFor(head: "mill" | "laser"): string {
  return head === "laser" ? "grbl-dynamic" : "grbl";
}
