import { libraryToolChanges } from "../../../cam/libraryChanges";
import { embedTool } from "../../../cam/toolPick";
import type { ToolDef } from "../../../cam/types";
import type { CADDocument } from "../../../model/document";

/**
 * The library tools loaded by hand while a toolpath dialog is open.
 *
 * Loading one replaces the job's copy, which every toolpath on that tool cuts
 * by, and the dialog reads its own fields from that copy. So the copy is
 * replaced at once and the old one kept here: Cancel puts it back, and so does
 * Apply for a tool that was tried and not kept. Without this, Cancel left the
 * other toolpaths changed, and Undo after Apply did too, because the undo step
 * was taken with the new copy already in place.
 */
export class ToolReloads {
  private readonly loaded = new Map<string, { was: ToolDef; now: ToolDef }>();

  constructor(
    private readonly doc: CADDocument,
    /** The toolpaths this dialog edits. The rest are the ones a reload changes behind its back. */
    private readonly ownOpIds: ReadonlySet<string>,
  ) {}

  /** Put the library's `tool` in the job, remembering the copy it replaces. */
  load(tool: ToolDef): ToolDef {
    const was = this.loaded.get(tool.id)?.was ?? this.doc.tools.find((t) => t.id === tool.id);
    const now = embedTool(this.doc.tools, tool, this.doc.material);
    if (was) this.loaded.set(tool.id, { was, now });
    return now;
  }

  /** How many other toolpaths cut differently once `toolId`'s reload is applied. */
  othersChanged(toolId: string | undefined): number {
    const entry = toolId === undefined ? undefined : this.loaded.get(toolId);
    if (!entry) return 0;
    const operations = this.doc.operations.filter((o) => !this.ownOpIds.has(o.id));
    const [found] = libraryToolChanges({ tools: [entry.was], operations }, [entry.now]);
    // A reload sets the depth per pass of the toolpath in the dialog only.
    return found?.changes.some((c) => c.key !== "stepdown") ? found.ops.length : 0;
  }

  /** Put every replaced copy back. */
  putBack(): void {
    for (const { was, now } of this.loaded.values()) this.swap(now, was);
  }

  /** After `putBack`: the reloads the applied toolpaths really run, made for good. */
  keep(toolIds: ReadonlySet<string | undefined>): void {
    for (const [id, { was, now }] of this.loaded) if (toolIds.has(id)) this.swap(was, now);
    this.loaded.clear();
  }

  /** By identity: a job replaced under the dialog (an undo, another file) is not ours to touch. */
  private swap(from: ToolDef, to: ToolDef): void {
    const i = this.doc.tools.indexOf(from);
    if (i >= 0) this.doc.tools[i] = to;
  }
}
