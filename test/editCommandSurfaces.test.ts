// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { Clipboard } from "../src/shell/clipboard";
import {
  type CommandContext,
  captionLong,
  EDIT_COMMANDS,
  EDIT_MENU_LAYOUT,
  resolveLayout,
  SEP,
} from "../src/shell/commands";
import { EditMenu } from "../src/ui/editMenu";
import { showShortcutOverlay } from "../src/ui/shortcutOverlay";

/**
 * The editing-command surfaces, now that one table describes them all.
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
 * These started as characterization tests, pinning what each surface rendered
 * before the extraction so the move could be proven behaviour-preserving. The
 * row/caption assertions still serve that purpose and are unchanged. The two
 * that encoded the DEFECT — no row ever greyed, real bindings missing from the
 * `?` overlay — now assert the fixed behaviour instead.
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
    fitSelection: () => {},
    cutPart: () => {},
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
    label: (el.querySelector("span:not(.fmenu-kbd):not(.fmenu-icon)")?.textContent ?? "").trim(),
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
      ["Copy", "Ctrl+C"],
      ["Cut", "Ctrl+X"],
      ["Paste", "Ctrl+V"],
      ["Duplicate", "Ctrl+D"],
      ["Select All", "Ctrl+A"],
      ["Delete Selected", "Del"],
      ["Join", "Ctrl+J"],
      ["Explode", "Ctrl+Shift+J"],
      ["Reverse", ""],
      ["Union", ""],
      ["Subtract (front from back)", ""],
      ["Intersect", ""],
      ["Make Block", "Ctrl+G"],
      ["Edit Block", "Ctrl+E"],
      ["Remove from Block", ""],
      ["Explode Block", "Ctrl+Shift+G"],
      ["Save Block to Library", ""],
      ["Insert Block…", ""],
      ["Trace Outline…", ""],
      ["Linear Pattern…", ""],
      ["Circular Pattern…", ""],
      ["Hexagonal Pattern…", ""],
      ["Regenerate Patterns", "Ctrl+Shift+P"],
      ["Nest Parts on Sheets…", ""],
      ["Copy Cut List", ""],
      ["Engrave Part Names", ""],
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
      "reverse",
      "boolean-union",
      "boolean-subtract",
      "boolean-intersect",
      "make-block",
      "edit-block",
      "remove-from-block",
      "explode-block",
      "save-block",
      "insert-block",
      "trace-image",
      "linear-pattern",
      "circular-pattern",
      "hex-pattern",
      "regenerate-patterns",
      "nest-parts",
      "copy-cut-list",
      "engrave-part-names",
      "edit-feature",
    ]);
    expect(openEditMenu(ctx).rows).toHaveLength(expected.length);
  });

  /**
   * WAS THE DEFECT. The Edit menu never greyed anything: `EditMenu.item()` took
   * no `enabled` parameter at all, so Paste was clickable with an empty
   * clipboard and Copy/Cut/Duplicate/Delete with nothing selected — each a
   * silent no-op, while the context menu greyed or hid the very same commands.
   * Both menus read one `enabled` predicate now.
   */
  test("rows that cannot run are greyed, not silently dead", () => {
    // Nothing selected, empty clipboard.
    const byLabel = new Map(openEditMenu().rows.map((r) => [r.label, r.disabled]));

    expect(byLabel.get("Copy")).toBe(true);
    expect(byLabel.get("Cut")).toBe(true);
    expect(byLabel.get("Duplicate")).toBe(true);
    expect(byLabel.get("Paste")).toBe(true);
    expect(byLabel.get("Delete Selected")).toBe(true);
    expect(byLabel.get("Join")).toBe(true);
    expect(byLabel.get("Explode")).toBe(true);
    expect(byLabel.get("Make Block")).toBe(true);
    expect(byLabel.get("Edit Block")).toBe(true);
    expect(byLabel.get("Remove from Block")).toBe(true);
    expect(byLabel.get("Explode Block")).toBe(true);
    expect(byLabel.get("Save Block to Library")).toBe(true);
    expect(byLabel.get("Insert Block…")).toBe(true);

    // Positive control: rows with no availability rule stay live, so the above
    // is greying-when-unavailable rather than greying everything.
    expect(byLabel.get("Select All")).toBe(false);
    expect(byLabel.get("Linear Pattern…")).toBe(false);
    expect(byLabel.get("Edit Feature…")).toBe(false);
  });

  test("a row comes back to life once its command can run", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    line.selected = true;

    const byLabel = new Map(openEditMenu(testContext(doc)).rows.map((r) => [r.label, r.disabled]));
    expect(byLabel.get("Copy")).toBe(false);
    expect(byLabel.get("Delete Selected")).toBe(false);
    // Still nothing on the clipboard, and one entity cannot be joined to itself.
    expect(byLabel.get("Paste")).toBe(true);
    expect(byLabel.get("Join")).toBe(true);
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
      ["Ctrl+Z", "Undo"],
      ["Ctrl+Shift+Z / Ctrl+Y", "Redo (either chord)"],
      ["Ctrl+G", "Make block"],
      ["Ctrl+E", "Edit block"],
      ["Ctrl+Shift+G", "Explode block"],
      ["Ctrl+J / Ctrl+Shift+J", "Join / explode"],
      ["Ctrl+Shift+P", "Regenerate stale patterns"],
      ["X", "Toggle construction geometry"],
      ["Z", "Zoom to selection"],
      ["Ctrl+B", "Design tree beside the drawing / back in the panel"],
      ["Ctrl while dragging", "Disable snapping for that move"],
      ["Shift + drag", "Marquee select, even starting over objects"],
      ["Space + drag / middle drag", "Pan"],
      ["Escape", "Cancel tool · clear selection"],
      ["Ctrl + click", "Pick individual points on a shape"],
      ["Double-click", "Select the connected chain of lines (or enter a block)"],
      ["Y", "Show / hide the cuts in the drawing"],
      ["Right drag / Shift + middle drag", "Turn the view"],
    ]);
  });

  test("the file chords stay out of the Editing section", () => {
    // Split on the " / " the overlay uses to pack two bindings into one row, so
    // a caption is compared as a whole token. Substring matching is not safe
    // here: "Ctrl+S" is a prefix of the "Ctrl+Shift+G" row and would report a
    // Save binding that is not there.
    const tokens = openOverlayEditingRows().flatMap(([c]) => c.split(" / "));

    // Positive control: the tokens really are being read, so the absences below
    // are absences and not an empty list.
    expect(tokens).toContain("Ctrl+D");
    expect(tokens).toContain("Ctrl+Shift+G");

    // Save/Open/New are File-menu commands, not editing ones, and are listed
    // under the File menu's own captions rather than here. Not an omission —
    // the completeness guard below covers everything the command table binds.
    expect(tokens).not.toContain("Ctrl+S");
    expect(tokens).not.toContain("Ctrl+O");
    expect(tokens).not.toContain("Ctrl+N");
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
  // Empty, and meant to stay that way. Ctrl+Shift+P lived here until the row
  // for it was added — it was captioned in both menus and live in onKeyDown
  // since it shipped, but the `?` overlay had never mentioned it.
  const KNOWN_MISSING: string[] = [];

  test("every command binding is listed", () => {
    const listed = new Set(openOverlayEditingRows().flatMap(([c]) => c.split(" / ")));

    // Positive control: the guard is reading real captions, so a miss below is
    // a real absence and not an empty set.
    expect(listed.has("Ctrl+D")).toBe(true);

    const missing = EDIT_COMMANDS.flatMap((c) => c.bindings ?? [])
      .map((b) => captionLong(b))
      .filter((cap) => !listed.has(cap));

    expect(missing.sort()).toEqual([...KNOWN_MISSING].sort());
  });
});
