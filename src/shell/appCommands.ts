/**
 * The chords that act on the SESSION rather than on the selection — undo/redo,
 * the file operations, the design-tree toggle, and the two help surfaces.
 *
 * A sibling of `EDIT_COMMANDS`, not a widening of it. Both share the binding
 * vocabulary (`KeyBinding`, `matchesBinding`, the caption renderers) and are
 * dispatched, documented and collision-checked through the union accessors at
 * the foot of this file — so there is exactly one answer to "what chords exist",
 * which is what the drift guard needs. What they do NOT share is a context.
 *
 * ## Why not one table
 *
 * `CommandContext` is precisely what an editing command needs: a clipboard, a
 * pointer position, `pushHistory`, `solve`. The session commands need none of
 * it, and folding them in would append one member per command to an interface
 * no editing command touches — putting `fileNew` within reach of `paste`, and
 * growing by one every time a chord like Save As is added. That heads straight
 * back to the 14-callback `EditMenuCallbacks` the command table was built to
 * delete. (Counts deliberately not quoted here: a number in prose beside a
 * table that grows is one more copy of a fact nothing keeps honest.)
 *
 * The decisive case is `undo`. `CommandContext.undo()` already exists and means
 * *"roll back the pushHistory I just did"* — it is what `attempt()` calls when a
 * command refuses:
 *
 *     ctx.pushHistory();
 *     const why = apply();
 *     if (why) { ctx.undo(); … }        // rollback, not user-undo
 *
 * and `App` wires it to `() => this.project.undoRedo("undo")` — the very call a
 * user-facing Undo makes. Folded into one table, the Undo row's `run` would be
 * `ctx.undo()`, character-for-character the rollback helper. One name, one call,
 * two intents, where changing either silently changes the other. The member
 * count is the symptom; that collision is the disease.
 *
 * ## What is deliberately not here
 *
 * **Space** is a modal pan *state*: it needs the `keyup` half, which no command
 * model here has. **The arrow-key nudge** is a continuous gesture — steps scaled
 * by modifiers, `ev.repeat` distinguishing a held key from a tap. Neither is a
 * discrete action, and an unexplained absence is how the next person
 * re-litigates it.
 */

import {
  captionLong,
  type EditCommand,
  EDIT_COMMANDS,
  type KeyBinding,
  matchesBinding,
} from "./commands";

/**
 * What a session command needs from the running editor. Disjoint from
 * {@link CommandContext} by design — see the note above.
 */
export interface AppCommandContext {
  undoRedo(dir: "undo" | "redo"): void;
  fileNew(): void;
  fileOpen(): void;
  fileSave(): void;
  fileSaveAs(): void;
  toggleDesignTree(): void;
  toggleCuts(): void;
  showHelp(): void;
  showShortcuts(): void;
}

export interface AppCommand {
  id: string;
  /** Menu label, and what the help guard names when a chord is undocumented. */
  label: string;
  /** Every chord that runs it; `bindings[0]` is the one a menu shows. */
  bindings: KeyBinding[];
  run(ctx: AppCommandContext): void;
}

export const APP_COMMANDS: AppCommand[] = [
  {
    id: "undo",
    label: "Undo",
    bindings: [{ key: "z", ctrl: true }],
    run: (ctx) => ctx.undoRedo("undo"),
  },
  {
    id: "redo",
    label: "Redo",
    // THREE chords, and the reason `bindings` is plural. Ctrl+Shift+Z is the one
    // Windows and Linux users reach for first, and it went undocumented in both
    // help surfaces for as long as it existed because the singular field could
    // not hold it. Ctrl+Y is here for muscle memory from other apps.
    bindings: [
      { key: "z", ctrl: true, shift: true },
      { key: "y", ctrl: true },
    ],
    run: (ctx) => ctx.undoRedo("redo"),
  },
  {
    id: "file-new",
    label: "New Project",
    bindings: [{ key: "n", ctrl: true }],
    run: (ctx) => ctx.fileNew(),
  },
  {
    id: "file-open",
    label: "Open…",
    bindings: [{ key: "o", ctrl: true }],
    run: (ctx) => ctx.fileOpen(),
  },
  {
    id: "file-save",
    label: "Save",
    bindings: [{ key: "s", ctrl: true }],
    run: (ctx) => ctx.fileSave(),
  },
  {
    id: "file-save-as",
    label: "Save As…",
    bindings: [{ key: "s", ctrl: true, shift: true }],
    run: (ctx) => ctx.fileSaveAs(),
  },
  {
    id: "toggle-design-tree",
    label: "Design tree beside the drawing / back in the panel",
    // Ctrl+B, not a bare "B": that is already the Bezier tool
    // (tools/shortcuts.ts), and a modifier-less key that both draws and opens a
    // panel is not a trade worth making.
    bindings: [{ key: "b", ctrl: true }],
    run: (ctx) => ctx.toggleDesignTree(),
  },
  {
    id: "toggle-cuts",
    label: "Show / hide the cuts in the drawing",
    // No modifier, like X and Z: it is pressed again and again while looking.
    bindings: [{ key: "y" }],
    run: (ctx) => ctx.toggleCuts(),
  },
  {
    id: "help",
    label: "Open the User Guide",
    bindings: [{ key: "F1" }],
    run: (ctx) => ctx.showHelp(),
  },
  {
    id: "shortcuts",
    label: "Show the shortcut reference",
    bindings: [{ key: "?" }],
    run: (ctx) => ctx.showShortcuts(),
  },
];

/** The chord a menu row shows for a session command — the first, by convention. */
export function primaryBinding(cmd: AppCommand): KeyBinding {
  return cmd.bindings[0];
}

/** Look one up by id. Throws: every caller has a literal id, so a miss is a typo. */
export function appCommand(id: string): AppCommand {
  const c = APP_COMMANDS.find((x) => x.id === id);
  if (!c) throw new Error(`unknown app command: ${id}`);
  return c;
}

/** The session command a keyboard event triggers, if any. */
export function appCommandForEvent(ev: KeyboardEvent): AppCommand | null {
  return APP_COMMANDS.find((c) => c.bindings.some((b) => matchesBinding(ev, b))) ?? null;
}

// --- the union ---------------------------------------------------------------

/**
 * One chord, whichever table it came from.
 *
 * The two tables exist because their contexts are disjoint; the *chords* are
 * one set, and everything that asks a question about chords asks it here.
 */
export interface Chord {
  commandId: string;
  label: string;
  binding: KeyBinding;
  /** Which table owns it — for error messages that name a file to go look in. */
  table: "edit" | "app";
}

/**
 * EVERY chord the application binds, from both tables.
 *
 * This is the whole mitigation for having two tables rather than one. Dispatch,
 * the help-coverage guard and the binding-collision test all read this — so a
 * chord cannot exist in one place and be invisible to the others, which is the
 * only way the split could reintroduce the drift it was meant to avoid. If some
 * consumer cannot be made to read it, the split is not worth keeping.
 */
export function allChords(): Chord[] {
  const out: Chord[] = [];
  const push = (id: string, label: string, bs: KeyBinding[] | undefined, table: "edit" | "app") => {
    for (const b of bs ?? []) out.push({ commandId: id, label, binding: b, table });
  };
  for (const c of EDIT_COMMANDS) {
    push(c.id, typeof c.label === "string" ? c.label : c.id, c.bindings, "edit");
  }
  for (const c of APP_COMMANDS) push(c.id, c.label, c.bindings, "app");
  return out;
}

/** Every chord as its spelled-out caption — what a help surface would print. */
export function allChordCaptions(): string[] {
  return allChords().map((c) => captionLong(c.binding));
}

/**
 * What a key event runs, from either table.
 *
 * One entry point so `App.onKeyDown` has a single lookup per phase rather than
 * one per table — the shape that let the two halves drift apart in the first
 * place. Session commands are all claimed before the active tool, which is where
 * their inline `if`s always sat.
 */
export type ChordHit =
  | { kind: "edit"; command: EditCommand }
  | { kind: "app"; command: AppCommand };

export function chordForEvent(
  ev: KeyboardEvent,
  phase: "before-tool" | "after-tool",
): ChordHit | null {
  const edit = EDIT_COMMANDS.find(
    (c) =>
      !!c.toolFirst === (phase === "after-tool") &&
      (c.bindings ?? []).some((b) => matchesBinding(ev, b)),
  );
  if (edit) return { kind: "edit", command: edit };
  if (phase !== "before-tool") return null;
  const app = appCommandForEvent(ev);
  return app ? { kind: "app", command: app } : null;
}
