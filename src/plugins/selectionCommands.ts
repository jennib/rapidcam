/**
 * Installed plugins' selection commands (plugin API 4), as the menus see them,
 * and the one road from a click to a changed design: {@link runSelectionCommand}.
 *
 * A run is all or nothing, and one undo step:
 *  1. The selection is copied (selectionApply.ts `readSelection`). Nothing changes.
 *  2. The plugin runs in a worker of its own, which is killed when it ends.
 *  3. A failure, a timeout, or a design that changed while it ran (the user kept
 *     working) ends the run there: nothing is applied.
 *  4. The log is checked and applied in one go, then ONE history entry is pushed
 *     with the state from before it. If applying throws partway the document is
 *     restored from that same state, and no entry is pushed.
 */

import type { CADDocument, DocSnapshot } from "../model/document";
import type { CommandParam } from "./definition";
import { acceptedSelection, type ApplyOutcome, applyEdits, readSelection } from "./selectionApply";
import type { CommandRunResult, Selection, SelectionType } from "./selectionData";

export interface PluginCommand {
  /** `plugin:<plugin>/<command>`. */
  id: string;
  pluginId: string;
  pluginName: string;
  /** The plugin's version: a first-run consent is asked again after an update. */
  version: string;
  commandId: string;
  name: string;
  description: string;
  accepts: SelectionType[];
  params: CommandParam[];
  /** Run the plugin's `run` in a fresh worker. Never rejects. */
  run: (selection: Selection, params: Record<string, number>) => Promise<CommandRunResult>;
}

const registry = new Map<string, PluginCommand>();

export function registerPluginCommand(c: PluginCommand): void {
  registry.set(c.id, c);
}

export function unregisterPluginCommand(id: string): void {
  registry.delete(id);
}

/** Installed commands, in install order. */
export function pluginCommands(): PluginCommand[] {
  return [...registry.values()];
}

export function findPluginCommand(id: string): PluginCommand | undefined {
  return registry.get(id);
}

/** Whether `cmd` can run on what is selected now: how many shapes it would be given. */
export function commandTargets(doc: CADDocument, cmd: Pick<PluginCommand, "accepts">): number {
  return acceptedSelection(doc, cmd.accepts).length;
}

/** The values a command runs with: each param's given value, checked, or its default. */
export function paramValues(params: readonly CommandParam[], given: Record<string, number> = {}): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of params) {
    let v = given[p.name];
    if (typeof v !== "number" || !Number.isFinite(v)) v = p.default;
    if (p.int) v = Math.round(v);
    if (p.min !== undefined) v = Math.max(p.min, v);
    if (p.max !== undefined) v = Math.min(p.max, v);
    out[p.name] = v;
  }
  return out;
}

export type CommandRunOutcome =
  | { ok: true; outcome: ApplyOutcome; skipped: number }
  | { ok: false; message: string };

export interface CommandRunHost {
  /** Record the state from before the run as one undo step. */
  pushHistory(before: DocSnapshot): void;
  solve(): void;
}

/** Run `cmd` on `doc`'s selection. Never rejects; every failure leaves `doc` as it was. */
export async function runSelectionCommand(
  doc: CADDocument,
  cmd: PluginCommand,
  given: Record<string, number>,
  host: CommandRunHost,
): Promise<CommandRunOutcome> {
  let read: ReturnType<typeof readSelection>;
  try {
    read = readSelection(doc, cmd.accepts);
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  if (read.selection.shapes.length === 0) return { ok: false, message: "nothing selected that it works on" };
  // Anything that changes the design while the plugin runs makes its log stale:
  // its refs were handed out for the selection as it WAS.
  let changed = false;
  const off = doc.onChange(() => {
    changed = true;
  });
  let r: CommandRunResult;
  try {
    r = await cmd.run(read.selection, paramValues(cmd.params, given));
  } catch (e) {
    r = { ok: false, message: (e as Error).message };
  } finally {
    off();
  }
  if (!r.ok) return { ok: false, message: String(r.message).slice(0, 500) };
  if (changed) return { ok: false, message: "the design changed while the command ran, so nothing was applied" };
  const before = doc.snapshot();
  let outcome: ApplyOutcome;
  try {
    outcome = applyEdits(doc, read, r.edits);
  } catch (e) {
    doc.restore(before);
    return { ok: false, message: String((e as Error).message).slice(0, 500) };
  }
  host.pushHistory(before);
  host.solve();
  return { ok: true, outcome, skipped: read.skipped };
}
