// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { Clipboard } from "../src/shell/clipboard";
import {
  captionLong,
  type CommandContext,
  EDIT_COMMANDS,
  EDIT_MENU_LAYOUT,
  resolveLayout,
  SEP,
} from "../src/shell/commands";
import { EditMenu } from "../src/ui/editMenu";
import { showShortcutOverlay } from "../src/ui/shortcutOverlay";

/**
 * CHARACTERIZATION of the editing-command surfaces, taken from the behaviour as
 * it stands before the command table is extracted.
 *
 * The editing command set is currently written down FOUR times with nothing
 * making the copies agree:
 *
 *   1. `app.ts onKeyDown`      — the real key bindings
 *   2. `app.ts onContextMenu`  — label + caption + ENABLEMENT + action
 *   3. `ui/editMenu.ts`        — label + caption + action, NO enablement
 *   4. `ui/shortcutOverlay.ts` — a hand-written caption list
 *
 * That is this repo's recurring defect class (see tools/shortcuts.ts, which
 * exists because the same thing had already happened to the TOOL table). The
 * overlay's own header comment names the cause: the editing rows are hand-typed
 * "because those bindings live in app.ts".
 *
 * These tests pin what each surface renders TODAY — drift included — so that
 * extracting a single table can be proven behaviour-preserving by re-running
 * them unchanged. The assertions that encode the DEFECT are marked `DRIFT:`;
 * they are expected to change in the follow-up that makes enablement consistent,
 * and changing them should be a visible, deliberate diff rather than a silent
 * side effect of the move.
 */

/**
 * A command context over a real (empty) document and no-op surroundings — the
 * seam that replaced the fourteen named callbacks the Edit menu used to take.
 */
function testContext(doc = new CADDocument({ width: 200, height: 200 })): CommandContext {
  const ctx: CommandContext = {
    doc,
    clipboard: new Clipboard(doc, { pushHistory: () => {}, solve: () => {} }),
    pushHistory: () => {},
    undo: () => {},
    solve: () => {},
    lastSolveConverged: () => true,
    flash: () => {},
    staleCount: () => 0,
    regenerateStalePatterns: () => {},
    deleteSelection: () => {},
    fitView: () => {},
    previewSink: () => {},
  };
  return ctx;
}

/** Open the Edit menu and return its rendered rows. */
function openEditMenu(ctx: CommandContext = testContext()): {
  rows: { label: string; caption: string; disabled: boolean; click: () => void }[];
} {
  const host = document.createElement("div");
  document.body.appendChild(host);
  new EditMenu(host, ctx);

  const btn = host.querySelector("button.btn") as HTMLButtonElement | null;
  if (!btn) throw new Error("no Edit button");
  btn.click();

  const dropdown = document.querySelector(".fmenu-dropdown") as HTMLElement | null;
  if (!dropdown) throw new Error("Edit dropdown did not open");

  const rows = [...dropdown.querySelectorAll(".fmenu-item")].map((el) => ({
    label: (el.querySelector("span:not(.fmenu-kbd)")?.textContent ?? "").trim(),
    caption: (el.querySelector(".fmenu-kbd")?.textContent ?? "").trim(),
    disabled: el.className.includes("disabled"),
    click: () => (el as HTMLElement).click(),
  }));
  return { rows };
}

/**
 * Open the `?` overlay and return its "Editing" section rows as caption→label.
 *
 * Closes via the overlay's own Close button rather than leaving it up: the
 * module keeps a `let open` guard that only its close path clears, so wiping
 * `document.body` between tests would leave the flag set and every later
 * `showShortcutOverlay()` would be a no-op.
 */
function openOverlayEditingRows(): [string, string][] {
  showShortcutOverlay();
  const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
  if (!dialog) throw new Error("shortcut overlay did not open");

  // Sections are unlabelled divs; find the one whose title div reads "Editing".
  const section = [...dialog.querySelectorAll("div")].find(
    (d) => d.firstElementChild?.textContent === "Editing",
  );
  if (!section) throw new Error("no Editing section");

  const rows = [...section.children]
    .slice(1) // drop the title
    .map((row) => {
      const spans = row.querySelectorAll("span");
      return [
        (spans[1]?.textContent ?? "").trim(), // .fmenu-kbd — the caption
        (spans[0]?.textContent ?? "").trim(), // the description
      ] as [string, string];
    });

  const closeBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Close") as
    | HTMLButtonElement
    | undefined;
  if (!closeBtn) throw new Error("no Close button");
  closeBtn.click();

  return rows;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("Edit menu — as it stands", () => {
  test("renders exactly these rows, in this order, with these captions", () => {
    const { rows } = openEditMenu();
    expect(rows.map((r) => [r.label, r.caption])).toEqual([
      ["Copy", "^C"],
      ["Cut", "^X"],
      ["Paste", "^V"],
      ["Duplicate", "^D"],
      ["Select All", "^A"],
      ["Delete Selected", "Del"],
      ["Join", "^J"],
      ["Explode", "^⇧J"],
      ["Linear Pattern…", ""],
      ["Circular Pattern…", ""],
      ["Regenerate Patterns", "^⇧P"],
      ["Rectangular Array…", ""],
      ["Circular Array…", ""],
      ["Edit Feature…", ""],
    ]);
  });

  /**
   * RESTATED, not preserved. The original asserted that row N fired callback N
   * of the fourteen-strong `EditMenuCallbacks` — an interface the command table
   * deleted. This checks the same property structurally: the menu renders the
   * layout's commands, in order, one row each. Every other assertion in this
   * file is unchanged from before the extraction.
   */
  test("each row is the layout's command, in order", () => {
    const ctx = testContext();
    const expected = resolveLayout(EDIT_MENU_LAYOUT, ctx, false).filter((e) => e !== SEP);
    expect(expected.map((c) => c.id)).toEqual([
      "copy",
      "cut",
      "paste",
      "duplicate",
      "select-all",
      "delete",
      "join",
      "explode",
      "linear-pattern",
      "circular-pattern",
      "regenerate-patterns",
      "rect-array",
      "circ-array",
      "edit-feature",
    ]);
    expect(openEditMenu(ctx).rows).toHaveLength(expected.length);
  });

  /**
   * DRIFT: the Edit menu has never greyed anything out. `EditMenu.item()` takes
   * no `enabled` parameter at all, so Paste is clickable with an empty clipboard
   * and Copy/Cut/Duplicate/Delete are clickable with nothing selected — each a
   * silent no-op, because none of those App methods says anything when it
   * declines. The context menu, for the SAME commands, greys Paste out
   * (`enabled: clipboard.length > 0`) and hides the selection commands outright.
   *
   * Two of the fourteen were patched individually rather than structurally —
   * see the comment in `App.explodeSelectedEntities`, which notes that
   * "Edit -> Explode is clickable with nothing selected" and pushes the message
   * down into the command. This assertion pins the un-patched majority.
   */
  test("DRIFT: no row is ever disabled, whatever the state", () => {
    const { rows } = openEditMenu();
    expect(rows.every((r) => !r.disabled)).toBe(true);
  });
});

describe("shortcut overlay — as it stands", () => {
  test("the Editing section lists exactly these hand-written rows", () => {
    expect(openOverlayEditingRows()).toEqual([
      ["Ctrl+C / Ctrl+X / Ctrl+V", "Copy / cut / paste"],
      ["Ctrl+D", "Duplicate"],
      ["Ctrl+A", "Select all"],
      ["Arrows (+Shift / +Alt)", "Nudge selection (larger / finer)"],
      ["Delete", "Delete selection"],
      ["Ctrl+Z / Ctrl+Y", "Undo / redo"],
      ["Ctrl+G / Ctrl+Shift+G", "Group / ungroup"],
      ["Ctrl+J / Ctrl+Shift+J", "Join / explode"],
      ["X", "Toggle construction geometry"],
      ["Ctrl+B", "Show / hide the design tree"],
      ["Ctrl while dragging", "Disable snapping for that move"],
      ["Shift + drag", "Marquee select, even starting over objects"],
      ["Space + drag / middle drag", "Pan"],
      ["Escape", "Cancel tool · clear selection"],
    ]);
  });

  /**
   * DRIFT: the overlay omits two bindings the Edit menu advertises, because the
   * two lists were typed independently. `Ctrl+Shift+P` (Regenerate Patterns) is
   * a real binding in `onKeyDown` and is captioned in both menus, but the `?`
   * overlay has never mentioned it. Ctrl+S / Ctrl+O / Ctrl+N are likewise real
   * and likewise absent.
   */
  test("DRIFT: real bindings missing from the overlay", () => {
    // Split on the " / " the overlay uses to pack two bindings into one row, so
    // a caption is compared as a whole token. Substring matching is not safe
    // here: "Ctrl+S" is a prefix of the "Ctrl+Shift+G" row and would report a
    // Save binding that is not there.
    const tokens = openOverlayEditingRows().flatMap(([c]) => c.split(" / "));

    // Positive control: the tokens really are being read, so the absences below
    // are absences and not an empty list.
    expect(tokens).toContain("Ctrl+D");
    expect(tokens).toContain("Ctrl+Shift+G");

    expect(tokens).not.toContain("Ctrl+Shift+P"); // Regenerate Patterns
    expect(tokens).not.toContain("Ctrl+S"); // Save
    expect(tokens).not.toContain("Ctrl+O"); // Open
    expect(tokens).not.toContain("Ctrl+N"); // New
  });
});

describe("the `?` overlay against the command table", () => {
  /**
   * The overlay's editing rows are still hand-written — they group related
   * bindings ("Ctrl+C / Ctrl+X / Ctrl+V") and cover gestures that are not
   * commands at all (drag to marquee, space to pan), so they are not simply the
   * table rendered.
   *
   * Hand-written is fine; hand-written and unchecked is what let a real binding
   * go unlisted. This guard fails if a command's binding is missing from the
   * overlay unless it is named below, so adding a command cannot silently skip
   * the reference the `?` key opens.
   */
  const KNOWN_MISSING = [
    // Regenerate Patterns. Captioned in both menus and live in onKeyDown since
    // it shipped, never listed here — the drift this guard exists to stop.
    // Removed from this list by the follow-up that adds the row.
    "Ctrl+Shift+P",
  ];

  test("every command binding is listed, or knowingly absent", () => {
    const listed = new Set(openOverlayEditingRows().flatMap(([c]) => c.split(" / ")));

    // Positive control: the guard is reading real captions, so a miss below is
    // a real absence and not an empty set.
    expect(listed.has("Ctrl+D")).toBe(true);

    const missing = EDIT_COMMANDS.filter((c) => c.binding)
      .map((c) => captionLong(c.binding))
      .filter((cap) => !listed.has(cap));

    expect(missing.sort()).toEqual([...KNOWN_MISSING].sort());
  });
});
