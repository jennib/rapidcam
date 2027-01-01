import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/**
 * Interface icons are drawn, not typed.
 *
 * `ui/stateIcons.ts` has argued this since the eye/eye-off pair was converted:
 * an emoji is a DARK filled glyph on a dark panel, it renders differently on
 * every platform, and it does not inherit the button's `currentColor`. The
 * argument was right and it was written down — and then five more emoji shipped
 * as buttons anyway, because a comment in one module cannot stop a call site in
 * another. The Layers panel ended up rendering
 * `[SVG eye] [SVG padlock] [🗜] [🗑]` in one row, measured 20×20, 20×20,
 * 17.2×19 and 15.1×19: three widths in four buttons, because an emoji's advance
 * width comes from the platform's emoji font rather than from the icon box.
 *
 * This is the thing that stops the next one. Prose asserting a property is a
 * TODO until something drives it.
 *
 * ## What is deliberately NOT banned
 *
 * - **Typographic marks** — `✓ ✕ ⬚ ▣ ⟷ ⚯ ✎ ⌀ ⊥ ▸ ▾`. These render from the UI
 *   font in the UI's own colour, which is the whole distinction being drawn.
 * - **`☕`** — prose in the "buy me a coffee" support link, not a control.
 * - **Comment lines.** The modules that replaced an emoji name it in their
 *   docs, and that documentation is the reason the rule is legible.
 *
 * ## Severity is a WORD
 *
 * `⚠` and `⛔` are banned below for a different reason from the button emoji,
 * and it is worth separating: they were never controls, and `⚠` renders from
 * the UI font perfectly well. They went because at the 11-12px these findings
 * are set at, `⚠` resolves to roughly a seven-pixel triangle whose interior
 * exclamation mark is about two pixels — there is no room for the detail that
 * distinguishes it from any other small triangle, so it marks severity without
 * communicating it. The repo's own author, reading a diff, asked what the
 * character was.
 *
 * So a finding now says `Warning · …` or `Error · …` in the severity colour it
 * already had. A word has no size floor, survives a screen reader, and reads
 * the same in the three places these messages surface: the panels, CLI stdout
 * (`cli/rcam.ts`) and MCP output (`mcp/server.ts`). `✗` went with them for
 * consistency — it was only ever the other half of the pair.
 *
 * Where the message already named the severity ("1 error", "missing: X",
 * "Over-constrained / conflicting"), the glyph was dropped and no word added,
 * rather than writing "Error · 1 error".
 */

/**
 * ## Where the rule applies
 *
 * `src/ui` was the whole scan, and the argument leaked out of it in both
 * directions. The 3-D window's transport controls were built in `src/app.ts`
 * and in a file under `src/cam` — `▶ Simulate`, `⏸ Pause`, `⟳ Reset View`,
 * typed straight into `textContent` on buttons — and this test had never
 * opened either file. So the surfaces were scanned by where the code happened
 * to live rather than by what it renders.
 *
 * `src/view` and `src/tools` are in too: `src/view` is the canvas renderer,
 * which is exempt from DRAWN icons (a canvas cannot take an `<svg>`) but not
 * from shipping an emoji, and `src/tools/icons.ts` is where the drawn icons
 * are defined.
 *
 * Deliberately NOT scanned: `src/docs` (help prose, which quotes the canvas
 * badges by name and should), `src/cam` beyond the preview module (G-code
 * comments, where `⌀` and `→` are the notation), and `cli/` + `mcp/`, whose
 * output is a terminal, not an interface.
 */
const SCAN = [
  "../src/ui",
  "../src/view",
  "../src/tools",
  "../src/app.ts",
].map((p) => fileURLToPath(new URL(p, import.meta.url)));

/**
 * Astral pictographs, plus the BMP characters that were standing in for an
 * icon or a severity word: `⚡` (a layer button), and `⚠`/`⛔`/`✗` (the
 * severity markers — see "Severity is a WORD" above).
 *
 * `⏱` (U+23F1) and `⏸` (U+23F8) joined them. Both sit in the run Segoe UI
 * Emoji claims on Windows, so either could come back coloured and at the emoji
 * font's advance width — the original complaint, exactly. `⏱` additionally
 * failed the size argument: it labelled the run-time estimate on a toolpath
 * card, set at 11px, where the hands that distinguish a stopwatch from any
 * other small circle are about a pixel. Both are now drawn icons
 * (`ICONS.pause`, `ICONS.clock`).
 */
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{26A1}\u{26D4}\u{26A0}\u{2717}\u{23F1}\u{23F8}]/u;

/**
 * The one emoji that is meant to be one: the banana for scale, asked for as such. It is
 * a joke as much as a button, and its picture is the point. The whole line is named, so
 * neither another emoji in that file nor this one anywhere else gets through with it.
 */
const ALLOWED = { file: "src/ui/cutsView.ts", code: 'this.bananaBtn.textContent = "🍌";' };

/** Every `.ts` under `pathOrFile`, or just it when it names a single file. */
function tsFilesUnder(pathOrFile: string): string[] {
  if (!statSync(pathOrFile).isDirectory()) {
    return pathOrFile.endsWith(".ts") ? [pathOrFile] : [];
  }
  const out: string[] = [];
  for (const name of readdirSync(pathOrFile)) {
    const p = join(pathOrFile, name);
    if (statSync(p).isDirectory()) out.push(...tsFilesUnder(p));
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/**
 * Whether a line is a comment.
 *
 * Deliberately conservative: only a line whose first non-whitespace is `//`,
 * `*` or `/*`. The tempting version strips a trailing `// …` off any line, but
 * a `//` also appears inside every `https://` string literal, so that version
 * truncates code lines and would HIDE an emoji sitting after one — a false
 * negative in a test whose whole job is not to have any.
 */
function isCommentLine(line: string): boolean {
  const t = line.trimStart();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
}

function isAllowed(file: string, line: string): boolean {
  return file.replace(/\\/g, "/").endsWith(ALLOWED.file) && line.trim().startsWith(ALLOWED.code);
}

function offendingLines(file: string): string[] {
  const found: string[] = [];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (isCommentLine(line) || isAllowed(file, line)) return;
      if (EMOJI.test(line)) found.push(`${file.replace(/\\/g, "/")}:${i + 1}  ${line.trim()}`);
    });
  return found;
}

describe("no emoji as interface icons", () => {
  const files = SCAN.flatMap(tsFilesUnder);

  // Positive control. Every assertion below is a NEGATIVE — "nothing found" —
  // and a scanner that walked an empty directory, or a regex that matched
  // nothing, would satisfy all of them while reading zero bytes.
  it("actually reads the interface source trees", () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files.some((f) => f.endsWith("layerRows.ts"))).toBe(true);
    expect(files.some((f) => f.endsWith("stateIcons.ts"))).toBe(true);
    expect(files.some((f) => f.endsWith("transform.ts"))).toBe(true);
    // Outside the old scan, and shipped `▶ ⏸ ⟳` because of it.
    expect(files.some((f) => f.endsWith("app.ts"))).toBe(true);
    expect(files.some((f) => f.endsWith("cutsPlayer.ts"))).toBe(true);
    expect(files.some((f) => f.endsWith("icons.ts"))).toBe(true);
  });

  // Second control, on the detector rather than the file list: prove the regex
  // fires on exactly the glyphs that were removed, and stays quiet on the
  // typographic marks the UI legitimately uses.
  it("flags the glyphs that were removed and spares the ones that stayed", () => {
    for (const bad of ["🗑", "🗜", "⚡", "🔒", "🔓", "🔍", "💡", "👁", "⛔", "⚠", "✗", "⏱", "⏸"]) {
      expect(EMOJI.test(`btn.innerHTML = "${bad}";`), `${bad} should be flagged`).toBe(true);
    }
    // `✓` stays — it marks a state that IS good, and has no severity word to
    // be. The rest are structural marks, not severity: `◀`/`▶` are the Compare
    // bar's prev/next arrows, a matched directional pair that renders from the
    // UI font, and `⟳` marks a stale-pattern line in the status bar and the
    // rotary overlay's canvas label — prose, where a drawn icon cannot go.
    for (const ok of ["✓", "✕", "⬚", "▣", "⟷", "⚯", "✎", "⌀", "⊥", "▸", "▾", "◀", "▶", "⟳"]) {
      expect(EMOJI.test(`el.textContent = "${ok}";`), `${ok} should be allowed`).toBe(false);
    }
  });

  // Third control: the comment filter must exempt documentation without
  // exempting code, or the rule quietly stops applying to anything.
  it("exempts comment lines only", () => {
    expect(isCommentLine("  * replacing 🗑.")).toBe(true);
    expect(isCommentLine("  // replacing 🗑.")).toBe(true);
    expect(isCommentLine("/** replacing 🗑. */")).toBe(true);
    expect(isCommentLine('  btn.innerHTML = "🗑";')).toBe(false);
    expect(isCommentLine('  const u = "https://x.test/🗑";')).toBe(false);
  });

  it("lets the banana through in its own place, and nothing else", () => {
    const line = `    ${ALLOWED.code}`;
    expect(isAllowed("C:/x/src/ui/cutsView.ts", line)).toBe(true);
    expect(isAllowed("C:\\x\\src\\ui\\cutsView.ts", line)).toBe(true);
    expect(isAllowed("C:/x/src/ui/topBar.ts", line)).toBe(false);
    expect(isAllowed("C:/x/src/ui/cutsView.ts", line.replace("🍌", "🍎"))).toBe(false);
    // It is still there: an exception for nothing should go.
    const cutsView = files.find((f) => f.replace(/\\/g, "/").endsWith(ALLOWED.file))!;
    expect(readFileSync(cutsView, "utf8")).toContain(ALLOWED.code);
  });

  it("has no emoji in any UI module's code", () => {
    const offenders = files.flatMap(offendingLines);
    expect(
      offenders,
      `Use a drawn icon instead — see STATE_ICONS in src/ui/stateIcons.ts:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });
});
