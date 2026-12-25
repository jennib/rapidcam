// @vitest-environment happy-dom

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { collectClosedLoops, pointInPolygon } from "../src/cam/loops";
import { en } from "../src/i18n/locales/en";
import { interiorPoint, refAtPoint, regionAtPoint, resolveRegion } from "../src/cam/regions";
import { BUNDLED, loadFromFile } from "../src/core/fontManager";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { TextEntity } from "../src/model/entities";
import { VCARVE_FLAT_DEPTH_LABEL } from "../src/cam/camTerms";
import { CUT_SOURCE, PUBLISHED_CUTS } from "../src/cam/materials";
import { DEFAULTS, TOOL_TYPE_LABELS } from "../src/cam/types";
import { StorageKeys } from "../src/core/storageKeys";
import { HELP_TOPICS } from "../src/docs/helpContent";
import { allChords } from "../src/shell/appCommands";
import { TOOL_SHORTCUTS } from "../src/tools/shortcuts";
import { showHelpDialog } from "../src/ui/helpDialog";
import { closeAllModals, isModalOpen } from "../src/ui/modal";
import { COLORS } from "../src/view/colors";

describe("Help Content & Dialog", () => {
  it("contains all expected help topics", () => {
    expect(HELP_TOPICS.length).toBe(15);
    const ids = HELP_TOPICS.map((t) => t.id);
    expect(ids).toContain("getting-started");
    expect(ids).toContain("2d-drafting");
    expect(ids).toContain("cad-modifications");
    expect(ids).toContain("constraints");
    expect(ids).toContain("cam-toolpaths");
    expect(ids).toContain("relief-milling");
    expect(ids).toContain("laser-machining");
    expect(ids).toContain("tufting");
    expect(ids).toContain("tool-library");
    expect(ids).toContain("post-processors-gcode");
    expect(ids).toContain("simulation-cnc");
    expect(ids).toContain("version-control");
    expect(ids).toContain("plugins");
    expect(ids).toContain("shortcuts-reference");
  });

  /**
   * The help tells people to download a file by name and run it. That name is
   * decided in `scripts/build-merge-driver.ts`, and the URL it is served from
   * is written down in `docs/version-control.md` — three copies of one fact.
   * Rename the artifact and the help keeps confidently handing out a 404, which
   * is the failure this file exists to prevent: the UI is allowed to be terse,
   * not to be wrong.
   */
  it("hands out the merge-driver name and URL the build actually produces", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const buildScript = readFileSync(join(root, "scripts/build-merge-driver.ts"), "utf8");
    const artifact = /OUT_FILE = "([^"]+)"/.exec(buildScript)?.[1];
    expect(artifact, "build script no longer names its output the same way").toBeTruthy();

    const topic = HELP_TOPICS.find((t) => t.id === "version-control");
    const text = JSON.stringify(topic);
    expect(text).toContain(artifact as string);
    expect(text).toContain(`https://rcamhub.com/${artifact}`);

    // And the published guide the help points at must agree, since that is the
    // page someone lands on when the four lines here are not enough.
    const doc = readFileSync(join(root, "docs/version-control.md"), "utf8");
    expect(doc).toContain(`https://rcamhub.com/${artifact}`);
    expect(text).toContain("rcamhub.com/docs/version-control.md");
  });

  /**
   * The holding-tabs help described two features that do not exist.
   *
   * It promised "Tab Styles: Triangular (ramped up/down) or Rectangular" and
   * "Automatic & Manual Placement … click along the vector path to drop tabs at
   * exact locations". `TabDef` carries enabled/strategy/count/spacing/width/
   * height — no style, no per-tab positions — and the program lifts Z at the
   * span edge, so every tab is flat-topped. It also offered "5mm wide by 2mm
   * high" as the worked example, which with any ordinary cutter leaves no tab
   * at all (the tool machines its own diameter out of the width).
   *
   * Guards the CLAIM, not the wording: the help may not offer a tab capability
   * the model cannot express, and must keep stating the one fact that makes
   * tabs work.
   */
  it("the holding-tabs help promises only tab features that exist", () => {
    const cam = HELP_TOPICS.find((t) => t.id === "cam-toolpaths");
    expect(cam, "cam-toolpaths topic").toBeTruthy();
    const sec = cam!.sections.find((s) => /holding tabs/i.test(s.heading));
    expect(sec, "a Holding Tabs section").toBeTruthy();
    const text = [sec!.body, ...(sec!.tips ?? [])].join(" ");

    // No tab style and no manual placement exist — TabDef has neither field.
    expect(text).not.toMatch(/triangular|ramped|tab styles?|rectangular/i);
    expect(text).not.toMatch(/manual placement|click along|exact locations/i);
    // Only the two real strategies may be described as placement.
    expect(text).toMatch(/by count|by spacing/i);

    // The safety-critical fact, stated positively so a rewrite cannot drop it:
    // a tab no wider than the cutter leaves nothing standing.
    expect(text).toMatch(/wider than|exceed/i);
    expect(text).toMatch(/diameter/i);
  });

  /**
   * The V-Carve help described a control that was never built.
   *
   * It said "Enable 'Flat Depth' to clear wide pockets with a flat endmill
   * before finishing details with the V-bit" — three claims, all false. There is
   * no Flat Depth control to enable; there is no flat-endmill clearing pass
   * anywhere in the codebase; and nothing runs before the V-bit. What exists is
   * the op's ordinary Depth field, which `vcarveParamsForOp` reads as the peel's
   * `maxDepth` — a floor the carve bottoms out on, with 0 meaning no floor at
   * all. A user hunting the dialog for the promised checkbox finds nothing, and
   * never learns that the field in front of them already is one.
   *
   * Guards the CLAIM, not the wording: the help may name only the control the
   * dialog actually renders, and must keep stating the two facts that make the
   * field usable — that it is a floor, and how to turn the floor off.
   */
  it("the V-carve help names the real depth control and invents no clearance pass", () => {
    const cam = HELP_TOPICS.find((t) => t.id === "cam-toolpaths");
    expect(cam, "cam-toolpaths topic").toBeTruthy();
    const sec = cam!.sections.find((s) => /v-carve & 3d sign/i.test(s.heading));
    expect(sec, "a V-Carve section").toBeTruthy();
    const text = [sec!.body, ...(sec!.tips ?? [])].join(" ");

    // The control it points at is the one the dialog puts on screen.
    expect(text).toContain(VCARVE_FLAT_DEPTH_LABEL);
    // Nothing is enabled, ticked or switched on — the field is always there.
    expect(text).not.toMatch(/enable|tick|switch on|turn on|check the box/i);
    // And no pass clears the floor before the V-bit gets there: `vcarveRegion`
    // is the whole toolpath, floor included.
    expect(text).not.toMatch(/before finishing|first pass|pre-?clear/i);

    // The two load-bearing facts, asserted positively so a rewrite cannot drop
    // them: the field is a floor, and 0 removes it.
    expect(text).toMatch(/\bfloor\b/i);
    expect(text).toMatch(/(depth to 0|0 for no floor|set depth to 0)/i);
    // The default is not neutral — a new v-carve is already floored — so the
    // help has to say which number it arrives at.
    expect(text).toContain(`${Math.abs(DEFAULTS.depth)}mm`);
  });

  /**
   * The relief topic hands out sixteen control names across four dialogs, and
   * this file exists because help naming a control the app does not have is how
   * the V-carve topic came to advertise an "Enable 'Flat Depth'" checkbox that
   * was never built.
   *
   * Asserted from BOTH sides on purpose: that the help still mentions each
   * label, and that the source still renders it. Checking only the second half
   * would quietly pass if the topic were rewritten to say nothing at all.
   */
  it("the relief help names only controls the app actually renders", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const topic = HELP_TOPICS.find((t) => t.id === "relief-milling");
    expect(topic, "the relief-milling topic is gone").toBeTruthy();
    const help = JSON.stringify(topic);

    const ui = [
      "src/ui/fileMenu.ts",
      "src/ui/stlImportDialog.ts",
      "src/ui/camBar/dialog/sections/cutSection.ts",
      "src/ui/camBar/dialog/sections/reliefRoughSection.ts",
      "src/cam/camTerms.ts",
      "src/i18n/locales/en.ts",
    ]
      .map((f) => readFileSync(join(root, f), "utf8"))
      .join("\n");

    for (const control of [
      "Import 3D Model (STL)",
      "Trace the perimeter and add a tabbed Profile cutout",
      "Z up (standard)",
      "Z down (carve the underside)",
      "Detail resolution",
      "Up axis",
      "Roughing pass",
      "Roughing Tool",
      "Contour the steep areas",
      "Tone curve (gamma, 1 = linear)",
      "Invert (carve the light areas)",
      "Background threshold (0\u20131)",
      "Carve boundary (optional)",
      // No unit in the name: the row label carries the DOCUMENT's display unit
      // ("Boundary offset (in, 0 = none)" in an inch project), so a help string
      // naming millimetres would be wrong half the time and unfindable here.
      "Boundary offset",
      "V-carve halftone (photo as V-grooves)",
      "Finish allowance",
    ]) {
      expect(help, `the relief help no longer mentions "${control}"`).toContain(control);
      expect(ui, `the relief help names a control the app does not render: "${control}"`).toContain(
        control,
      );
    }
  });

  it("the picture-tracing help names only controls the app actually renders", async () => {
    const { en } = await import("../src/i18n/locales/en");
    const section = HELP_TOPICS.flatMap((t) => t.sections).find(
      (s) => s.heading === "Tracing a Picture",
    );
    const help = JSON.stringify(section);
    for (const control of [
      en.menu.importImage,
      en.pictureUse.trace,
      en.imageTrace.pictureWidth,
      en.imageTrace.clearance,
      en.imageTrace.darkSubject,
      en.imageTrace.threshold,
      en.properties.traceOutline,
    ]) {
      expect(help, `the help no longer mentions "${control}"`).toContain(control);
    }
    expect(JSON.stringify(HELP_TOPICS)).toContain(`choose ${en.pictureUse.carve}`);
  });

  it("every topic has valid required fields and non-empty sections", () => {
    for (const topic of HELP_TOPICS) {
      expect(topic.id).toBeTruthy();
      expect(topic.title).toBeTruthy();
      expect(topic.summary).toBeTruthy();
      expect(topic.keywords.length).toBeGreaterThan(0);
      expect(topic.sections.length).toBeGreaterThan(0);
      for (const section of topic.sections) {
        expect(section.heading).toBeTruthy();
        expect(section.body).toBeTruthy();
      }
    }
  });

  it("opens the help dialog and registers modal", () => {
    closeAllModals();
    expect(isModalOpen()).toBe(false);

    showHelpDialog();
    expect(isModalOpen()).toBe(true);

    const dialogHeader = document.querySelector(".tp-dialog-header h3");
    expect(dialogHeader?.textContent).toContain("RapidCAM Documentation");

    closeAllModals();
    expect(isModalOpen()).toBe(false);
  });
});

/**
 * The help text is prose, so nothing type-checks it against the app. It shipped
 * describing a `#var` formula prefix, a "Variables Panel (Ctrl+B)", modulo and
 * a `Math.*` function library — none of which exist — plus a table of six
 * single-key constraint shortcuts that are all drawing-tool keys, and "Fit View:
 * press F" when F is the Fillet tool. A user following any of that gets a broken
 * formula or the wrong tool.
 *
 * These guards pin the claims that CAN be checked mechanically against their
 * source of truth. They target the CLAIM, not the word — the corrected text
 * mentions modulo and constraint shortcuts precisely to say they do not exist.
 */
describe("Help content stays true to the app", () => {
  const allText = JSON.stringify(HELP_TOPICS);
  const tables = HELP_TOPICS.flatMap((t) => t.sections).flatMap((s) => (s.table ? [s.table] : []));

  it("documents every single-key tool shortcut correctly, and invents none", () => {
    const toolTables = tables.filter((t) => t.headers[0] === "Key" && t.headers[1] === "Tool");
    expect(toolTables.length, "the tool-shortcut table must exist to be checked").toBe(1);
    const rows = toolTables[0].rows;
    expect(rows.length).toBeGreaterThan(10);

    for (const [key, tool] of rows) {
      const k = key.toLowerCase();
      // "X" is the construction-geometry toggle in app.ts, not a TOOL_SHORTCUTS entry.
      if (k === "x") continue;
      const actual = TOOL_SHORTCUTS[k];
      expect(actual, `help lists "${key}" as ${tool}, but no tool is bound to it`).toBeTruthy();
      const claimed = tool.toLowerCase();
      expect(
        claimed.includes(actual) || actual.includes(claimed.split(/[ /]/)[0]),
        `help says "${key}" is "${tool}", but it activates "${actual}"`,
      ).toBe(true);
    }
  });

  /**
   * The region-picking help names a control ("Click inside an area (flood fill)")
   * and promises a
   * behaviour (a letter's counter is pickable on LIVE text). Both are claims about
   * the app, and both are cheap to check — a renamed dropdown option or a
   * regression in text loop identity would otherwise leave the help quietly wrong.
   */
  // `allText` is JSON, so every quote in the help prose arrives escaped.
  const plainText = allText.replace(/\\"/g, '"');

  it("names the boundary-mode control the dialog actually offers", () => {
    const claim = plainText.match(/"What to cut" to "([^"]+)"/);
    expect(claim, "the region-picking help must exist to be checked").toBeTruthy();
    const src = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "src",
        "ui",
        "camBar",
        "dialog",
        "sections",
        "geometrySection.ts",
      ),
      "utf8",
    );
    // The option labels are translated now (i18n), so the dialog source holds a
    // key, not the words. Follow the words to their key in the ENGLISH
    // dictionary — the help is English — and require that key to be what an
    // <option> renders. Same claim as before, one hop further.
    const words = (claim as RegExpMatchArray)[1];
    const keys = Object.entries(en.toolpath as Record<string, unknown>)
      .filter(([, v]) => v === words)
      .map(([k]) => k);
    expect(
      keys.some((k) => new RegExp(`<option[^>]*>\\$\\{t\\("toolpath\\.${k}"\\)\\}<`).test(src)),
      `help tells the user to pick "${words}", which is not an option in the dialog`,
    ).toBe(true);
  });

  /**
   * The help tells the reader Start depth is hidden until they expand the Cut
   * section. That is a claim about the dialog, and a cheap one to check: if the
   * row stops being advanced — or the disclosure is renamed — the sentence sends
   * someone hunting for a control that is sitting in plain sight, or for a link
   * that no longer says that.
   */
  it("only says Start depth is behind a disclosure while the row really is", () => {
    expect(/Start depth/.test(plainText), "the Start depth help must exist to be checked").toBe(
      true,
    );
    const claimsHidden = /Start depth[\s\S]{0,400}?Show N more/.test(plainText);
    const src = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "src",
        "ui",
        "camBar",
        "dialog",
        "sections",
        "cutSection.ts",
      ),
      "utf8",
    );
    // `markAdvanced(startRow.el)` is what puts it behind the section's link.
    const rowIsAdvanced = /markAdvanced\(startRow\.el\)/.test(src);
    expect(
      claimsHidden,
      rowIsAdvanced
        ? "Start depth IS an advanced row, so the help should say where to find it"
        : "Start depth is NOT an advanced row any more — the help still says it is hidden",
    ).toBe(rowIsAdvanced);
    // The link is built as `Show ${n} more ▾` in dialogDom.ts, never the literal
    // "Show more" — so the sentence is pinned to the label the app really builds.
    const dom = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "src",
        "ui",
        "camBar",
        "dialog",
        "dialogDom.ts",
      ),
      "utf8",
    );
    // The link text is translated now: dialogDom renders the `toolpath.showMore`
    // plural key, so require that it does, and that its ENGLISH text (the help
    // is English) still says "Show {n} more".
    expect(dom, 'the help names a "Show N more" link the dialog no longer builds').toMatch(
      /tPlural\("toolpath\.showMore"/,
    );
    const showMore = (en.toolpath as Record<string, unknown>).showMore as Record<string, string>;
    expect(showMore.other, "the English link no longer says Show N more").toMatch(/^Show \{n\} more/);
  });

  /**
   * The relief help states which side of the Background threshold counts as
   * background. It said "below" while `rasterEngrave` blanks a dot AT OR ABOVE
   * the threshold (`g >= whiteThreshold`, three call sites), and the row's own
   * tooltip, `cam/types.ts`, the schema and the authoring guide all say at/above
   * — so following the help set the threshold the wrong way and blanked the
   * subject instead of the backdrop. Pinned to the code, not a remembered rule.
   */
  it("says the background threshold the same way round the code implements it", () => {
    const tip = plainText.match(/Background threshold \(0\u20131\)([^"]*)/);
    expect(tip, "the Background threshold tip must exist to be checked").toBeTruthy();
    const sentence = (tip as RegExpMatchArray)[1];
    expect(sentence, "the relief help must say which side of the threshold is background").toMatch(
      /at or above/,
    );
    expect(sentence, 'the help states the inverted rule ("below ... background")').not.toMatch(
      /\bbelow\b/,
    );
    const eng = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cam", "rasterEngrave.ts"),
      "utf8",
    );
    // The comparison's direction is the load-bearing fact; the sentence above
    // must move with it.
    expect(eng, "rasterEngrave must still blank the background at/above the threshold").toMatch(
      /g >= whiteThreshold/,
    );
  });

  it("only promises picking inside live text if a text counter really resolves", async () => {
    expect(/counter inside an "o"/i.test(plainText)).toBe(true);
    const here = dirname(fileURLToPath(import.meta.url));
    const bytes = readFileSync(join(here, "..", "public", "fonts", "roboto-regular.woff"));
    const { id: fontId } = await loadFromFile({
      name: "roboto.woff",
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    } as unknown as File);

    // A WORD, not a lone glyph: with one shared id per contour a single "o" still
    // resolves by luck (outer ∩ counter == counter). It takes a second glyph for
    // the ambiguity to bite, so a lone "o" here would guard nothing.
    const doc = new CADDocument({ width: 300, height: 150 });
    doc.add(new TextEntity("Hello", fontId, 40, { x: 20, y: 40 }));
    const loops = collectClosedLoops(doc.entities);
    const counters = loops.filter((l) =>
      loops.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
    );
    expect(counters.length, "Hello has counters in e and o").toBeGreaterThanOrEqual(2);

    const ringArea = (r: Vec2[]) => {
      let a = 0;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++)
        a += r[j].x * r[i].y - r[i].x * r[j].y;
      return Math.abs(a / 2);
    };

    for (const counter of counters) {
      const p = interiorPoint(counter.verts) as Vec2;
      const live = regionAtPoint(p, loops);
      const ref = refAtPoint(p, loops);
      expect(ref, "clicking inside the counter must produce a region ref").toBeTruthy();
      const resolved = resolveRegion(ref as NonNullable<typeof ref>, loops);
      expect(
        resolved,
        "the help says a letter counter is pickable on live text; it did not resolve",
      ).not.toBeNull();
      // ...and it must be the face that was clicked, not some other letter's.
      expect(
        ringArea((resolved as NonNullable<typeof resolved>).outer),
        "the picked counter resolved to a different face",
      ).toBeCloseTo(ringArea((live as NonNullable<typeof live>).outer), 3);
    }
  });

  it("never presents a key as activating a tool it does not activate", () => {
    // Catches prose like "Fit View: Press (F)" when f is the Fillet tool.
    for (const m of allText.matchAll(/Press \(([A-Za-z])\)/g)) {
      const k = m[1].toLowerCase();
      const bound = TOOL_SHORTCUTS[k];
      const ctx = allText.slice(Math.max(0, m.index - 60), m.index);
      if (!bound) continue;
      expect(
        ctx.toLowerCase().includes(bound),
        `"Press (${m[1]})" appears after "...${ctx.slice(-40)}", but ${m[1]} activates "${bound}"`,
      ).toBe(true);
    }
  });

  it("does not document formula syntax the evaluator rejects", () => {
    // The `#` sigil never parsed: expr.ts tokenises identifiers as [a-zA-Z_].
    expect(allText).not.toMatch(/#\w+\s*=/);
    expect(allText).not.toContain("Math.sqrt");
    expect(allText).not.toContain("Math.round");
    // The CLAIM, not the word: "Modulo (%)" listed as a supported operator.
    expect(allText).not.toMatch(/Modulo \(%\)/i);
  });

  it("has no 'Key' column anywhere that names keys the app does not bind", () => {
    // The first guard only looked at headers[0], and MISSED a second fabricated
    // table whose Key column sat third ("Constraint | Glyph | Key | ..."),
    // listing C/H/V/P/K/E for constraints. Found by opening the app and reading
    // the page. Check EVERY column called Key, wherever it sits.
    for (const t of tables) {
      const col = t.headers.findIndex((h) => /^key$/i.test(h));
      if (col < 0) continue;
      for (const row of t.rows) {
        const cell = (row[col] ?? "").trim();
        if (!/^[A-Za-z]$/.test(cell)) continue; // "—", "Ctrl+S" etc. handled elsewhere
        if (cell.toLowerCase() === "x") continue; // construction toggle, not a tool
        const bound = TOOL_SHORTCUTS[cell.toLowerCase()];
        const label = row
          .filter((_, n) => n !== col)
          .join(" ")
          .toLowerCase();
        expect(
          bound,
          `table claims "${cell}" for "${label.slice(0, 40)}", but nothing is bound to it`,
        ).toBeTruthy();
        expect(
          label.includes(bound) || bound.includes(label.split(/[ /]/)[0]),
          `table claims "${cell}" for "${label.slice(0, 40)}", but it activates "${bound}"`,
        ).toBe(true);
      }
    }
  });

  it("names no Ctrl chord the app does not bind", () => {
    // The gap the guards above left. Both of them skip anything that is not a
    // single letter ("Ctrl+S etc. handled elsewhere" — it wasn't), so the help
    // could claim Ctrl+Shift+E for Explode in two places while the app binds
    // Ctrl+Shift+J and nothing at all binds E with modifiers. Found by driving
    // the app after the command itself turned out to be a silent no-op.
    //
    // Source of truth is `allChords()` — BOTH command tables, read as data.
    //
    // This guard used to parse app.ts with a regex, because half the chords were
    // inline `if`s in onKeyDown and there was nothing else to read. It said it
    // "cannot drift"; it drifted the moment #103 moved bindings out of the file
    // it was scraping, and again when the rest followed. There is no source text
    // in it now, so it cannot rot that way again.
    //
    // `test/chordCoverage.test.ts` asks the fuller question — every chord
    // documented in EITHER surface, and nothing documented that is unbound.
    // This one keeps the narrower User-Guide-only direction it has always had.
    const bound = new Set<string>();
    for (const c of allChords()) {
      if (c.binding.key.length === 1) bound.add(c.binding.key.toLowerCase());
    }
    expect(
      bound.size,
      "no bindings in either command table — they have been gutted",
    ).toBeGreaterThan(8);

    const chords = [...allText.matchAll(/Ctrl ?\+ ?(?:Shift ?\+ ?)?([A-Za-z])(?![A-Za-z])/g)].map(
      (m) => m[1].toLowerCase(),
    );
    expect(
      chords.length,
      "no Ctrl chords found in the help — the regex has rotted",
    ).toBeGreaterThan(3);
    for (const k of chords) {
      expect(bound.has(k), `help names Ctrl+${k.toUpperCase()}, which nothing binds`).toBe(true);
    }
  });

  it("names the solver-health colours the renderer actually paints", () => {
    // The canvas has exactly three states: a distinct blue for under-defined, a
    // distinct red for conflict, and — for fully constrained — no colour of its
    // own at all, because the entity simply returns to its LAYER colour. The
    // help claimed green for that third state; green is the Design Tree icon,
    // not the geometry, and a reader waiting for green geometry waits forever.
    const solverTips = HELP_TOPICS.flatMap((t) => t.sections)
      .filter((s) => s.heading.includes("Degrees of Freedom"))
      .flatMap((s) => s.tips ?? []);
    expect(solverTips.length, "the solver-health section must still exist").toBeGreaterThan(0);
    const text = solverTips.join(" ").toLowerCase();

    expect(COLORS.entityUnderDefined).toBeTruthy();
    expect(COLORS.entityConflict).toBeTruthy();
    expect(text).toMatch(/under-constrained \(blue\)/);
    expect(text).toMatch(/conflict \(red\)/);
    // There is no third geometry colour to name...
    expect(COLORS).not.toHaveProperty("entityFullyDefined");
    // ...so the help must not promise one.
    expect(text).not.toMatch(/fully constrained \(green\)/);
    expect(text).toMatch(/layer colour/);
  });

  it("does not offer a click target the app never draws", () => {
    // "Click on the flagged red badge to delete the conflicting constraint"
    // described a badge that does not exist. Deleting a conflicting constraint
    // goes through the Design Tree's Constraints section.
    const all = HELP_TOPICS.flatMap((t) => t.sections)
      .flatMap((s) => [s.body, ...(s.tips ?? [])])
      .join(" ")
      .toLowerCase();
    expect(all).not.toMatch(/red badge/);
  });

  it("does not claim the app talks to a machine over USB", () => {
    // A whole section described a "Direct WebSerial USB Machine Sender" with jog
    // controls, a DRO, probing, feed-rate overrides and an E-Stop warning. None
    // of it existed: `navigator.serial` appeared nowhere but that page. What the
    // app really does is hand the program to gSender/ncSender over HTTP, or open
    // it in GEditor — a shop reading the old text would have gone looking for a
    // Connect button that was never there.
    //
    // Tied to the source of truth rather than to the word: if someone builds a
    // WebSerial sender, `navigator.serial` will appear in src/ and this guard
    // steps aside on its own.
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
    const usesWebSerial = readdirSync(srcDir, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.includes("helpContent"))
      .some((f) => {
        const p = join(srcDir, f);
        return statSync(p).isFile() && readFileSync(p, "utf8").includes("navigator.serial");
      });
    if (usesWebSerial) return;
    expect(
      allText,
      "help describes a serial/USB machine connection the app has not got",
    ).not.toMatch(/WebSerial|navigator\.serial|\bDRO\b|jog controls?/i);
  });

  it("does not promise fonts the app does not ship", () => {
    // The help described "built-in single-stroke Hershey fonts", twice, plus a
    // best-practice tip telling people to use them. The word appeared nowhere
    // else in the repo: BUNDLED is Roboto Regular and Bold, both outline fonts,
    // and no single-stroke engine exists. Someone following that advice went
    // looking for a font list that has never been there.
    //
    // The CLAIM, not the word: text naming Hershey to say it is NOT included
    // would be fine — what must not reappear is the app being said to have one.
    expect(allText).not.toMatch(/(includes?|built[- ]in|ships? with)[^".]{0,40}Hershey/i);
    expect(allText).not.toMatch(/Hershey[^".]{0,40}(included|built[- ]in|bundled)/i);
    // Anything named as a bundled font has to actually be bundled.
    const bundled = BUNDLED.map((b) => b.name.toLowerCase());
    // The whole sentence, not just what follows the phrase — the font is named
    // before it ("Roboto Regular and Bold ship with the app").
    for (const m of allText.matchAll(/[^.!?"]*ships? with the app[^.!?"]*/gi)) {
      const claim = m[0].toLowerCase();
      expect(
        bundled.some((n) => claim.includes(n.split(" ")[0])),
        `help says something ships with the app that isn't in BUNDLED: "${m[0].slice(0, 80)}"`,
      ).toBe(true);
    }
  });

  /**
   * The Tool Library topic was titled "… Feeds & Speeds Calculator" and listed
   * a Bullnose tool and a Laser Tool with a PWM frequency. The app has no
   * calculator (you type speeds and feeds in), and a tool is one of the
   * ToolType values — nothing else can be made in the library.
   */
  it("the Tool Library topic promises no calculator and only real tool types", () => {
    const topic = HELP_TOPICS.find((t) => t.id === "tool-library")!;
    const text = JSON.stringify(topic);
    expect(text).not.toMatch(/calculator/i);
    expect(allText).not.toMatch(/(feeds?|speeds?)[^".]{0,20}calculat(or|es? (them|it) for you)/i);
    expect(text).not.toMatch(/bull ?nose|corner radius|laser tool|PWM|wattage|spot diameter/i);

    // Each tool-type tip is "<Label>: …"; every label must be a real type, and
    // every real type must be listed.
    const library = topic.sections.find((s) => s.heading === "Tool Library Management")!;
    const labels = new Set(Object.values(TOOL_TYPE_LABELS));
    // Not offered to everybody yet, so it is told in the section that is shown with it.
    labels.delete(TOOL_TYPE_LABELS["thread-mill"]);
    const threads = HELP_TOPICS.flatMap((t) => t.sections).filter((s) => /thread mill/i.test(JSON.stringify(s)));
    expect(threads.map((s) => s.heading)).toEqual(["Thread: a hole a screw turns into"]);
    localStorage.clear();
    expect(threads[0].shown?.()).toBe(false);
    localStorage.setItem(StorageKeys.threads, "1");
    expect(threads[0].shown?.()).toBe(true);
    localStorage.clear();
    const typeTips = (library.tips ?? [])
      .map((tip) => tip.split(":")[0].trim())
      .filter((head) => !/import|search|filter/i.test(head));
    expect(typeTips.length).toBeGreaterThan(0);
    for (const head of typeTips) {
      expect(labels.has(head), `"${head}" is not a ToolType label`).toBe(true);
    }
    expect(new Set(typeTips)).toEqual(labels);

    // The formulas stay, labelled as reference.
    const ref = topic.sections.filter((s) => /reference/i.test(`${s.heading} ${s.body}`));
    expect(ref.some((s) => s.codeSnippet)).toBe(true);
    // The material table used to be a reference to type in by hand, from no
    // named source. It is now what choosing a material applies, so it names
    // where its numbers come from and is built from the very rows the app
    // writes (cam/materials.ts): a table typed out a second time would drift.
    const tables = topic.sections.filter((s) => s.table && /material/i.test(s.heading));
    expect(tables).toHaveLength(1);
    expect(tables[0].body).toContain(CUT_SOURCE.publisher);
    expect(tables[0].table!.rows).toHaveLength(PUBLISHED_CUTS.length);
    for (const [i, c] of PUBLISHED_CUTS.entries()) {
      expect(tables[0].table!.rows[i].slice(2)).toEqual(
        [c.spindleSpeed, c.feedrate, c.plungeRate].map((n) => n.toLocaleString("en-US")).concat(String(c.stepdown)),
      );
    }
  });

  it("does not present a table of single-key constraint shortcuts", () => {
    // Every letter is already a drawing tool; app.ts dispatches single keys
    // through TOOL_SHORTCUTS only, so "press P for Parallel" would just switch
    // to the Polyline tool.
    const bad = tables.filter((t) => t.headers[0] === "Key" && t.headers.includes("Constraint"));
    expect(bad).toEqual([]);
  });
});
