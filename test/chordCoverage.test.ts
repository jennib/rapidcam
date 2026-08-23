// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { HELP_TOPICS } from "../src/docs/helpContent";
import { allChordCaptions, allChords, APP_COMMANDS } from "../src/shell/appCommands";
import { captionLong, EDIT_COMMANDS } from "../src/shell/commands";
import { showShortcutOverlay } from "../src/ui/shortcutOverlay";

/**
 * Every chord the app binds is documented, and everything documented is bound.
 *
 * This is the guard the command-table work exists to make possible. It used to
 * be un-askable as a data question: half the chords were inline `if`s in
 * `App.onKeyDown`, so `helpContent.test.ts` had to UNION the table with a
 * **regex over app.ts source** — and that regex was rewritten once already, the
 * week #103 moved bindings out of the file it was scraping. A guard that parses
 * source is one refactor from being wrong, and it fails in the direction that
 * looks like success.
 *
 * Both tables are read through `allChords()`. That single accessor is the whole
 * mitigation for keeping editing and session commands in separate tables: their
 * *contexts* are disjoint by design, but their *chords* are one set, and every
 * question about chords is asked here.
 *
 * "Documented" means **either** surface, deliberately. The `?` overlay groups
 * the editing chords; the User Guide carries the file operations under File.
 * Asking per-section would quietly demote this to "every editing chord is
 * documented", which is the half-true claim that lets the next one slip through.
 */

/** Every string in the User Guide, flattened. */
function helpText(): string {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(HELP_TOPICS);
  return out.join("\n");
}

/** Every caption rendered by the `?` overlay, across all its sections. */
function overlayText(): string {
  document.body.innerHTML = "";
  showShortcutOverlay();
  const dialog = document.querySelector(".tp-dialog");
  const text = (dialog as HTMLElement | null)?.textContent ?? "";
  const close = [...(dialog?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === "Close",
  ) as HTMLButtonElement | undefined;
  close?.click(); // the module keeps an `open` flag only its close path clears
  return text;
}

/** Both surfaces, whitespace-stripped: the guide writes "Ctrl + Y", the overlay "Ctrl+Y". */
function documentedText(): string {
  return `${helpText()}\n${overlayText()}`.replace(/\s+/g, "");
}

describe("chord coverage", () => {
  it("carries EVERY binding from BOTH tables", () => {
    // The falsifiable part of keeping two tables, and the reason the old
    // EDIT_COMMANDS-only collision test could be retired in favour of the one
    // below: this must be a superset, not merely non-empty.
    //
    // Counts are DERIVED from the source tables rather than written down. A
    // hardcoded floor ("more than 15") would let allChords() silently drop half
    // the edit table and still pass — at which point the collision test below
    // would pass vacuously, having nothing left to collide. That is the same
    // blind spot the guard is supposed to close.
    const chords = allChords();
    const editBindings = EDIT_COMMANDS.flatMap((c) => c.bindings ?? []);
    const appBindings = APP_COMMANDS.flatMap((c) => c.bindings);

    expect(chords.filter((c) => c.table === "edit")).toHaveLength(editBindings.length);
    expect(chords.filter((c) => c.table === "app")).toHaveLength(appBindings.length);
    expect(chords).toHaveLength(editBindings.length + appBindings.length);

    // And by membership, not just by count — a swapped row would keep the count.
    const captions = new Set(chords.map((c) => captionLong(c.binding)));
    for (const b of [...editBindings, ...appBindings]) {
      expect(captions.has(captionLong(b)), `${captionLong(b)} missing from allChords()`).toBe(true);
    }
  });

  it("every bound chord is documented somewhere", () => {
    const doc = documentedText();
    const undocumented = allChords()
      .filter((c) => !doc.includes(captionLong(c.binding).replace(/\s+/g, "")))
      .map((c) => `${captionLong(c.binding)} (${c.commandId}, ${c.table} table)`);

    expect(
      undocumented,
      `bound but undocumented:\n  ${undocumented.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every Ctrl chord the docs name is actually bound", () => {
    const bound = new Set(allChordCaptions().map((c) => c.replace(/\s+/g, "")));
    const named = [
      ...`${helpText()}\n${overlayText()}`.matchAll(
        /Ctrl ?\+ ?(?:Shift ?\+ ?)?([A-Za-z0-9])(?![A-Za-z0-9])/g,
      ),
    ].map((m) => m[0].replace(/\s+/g, ""));

    // Positive control: chords really are being scraped out of the prose.
    expect(named.length).toBeGreaterThan(5);

    const unbound = [...new Set(named)].filter((c) => !bound.has(c));
    expect(unbound, `documented but bound nowhere: ${unbound.join(", ")}`).toEqual([]);
  });

  it("no two commands claim the same chord", () => {
    // Across BOTH tables — the collision the split could otherwise hide.
    const seen = new Map<string, string>();
    for (const c of allChords()) {
      const cap = captionLong(c.binding);
      const owner = `${c.commandId} (${c.table})`;
      expect(seen.has(cap), `${cap} claimed by both ${seen.get(cap)} and ${owner}`).toBe(false);
      seen.set(cap, owner);
    }
  });
});
