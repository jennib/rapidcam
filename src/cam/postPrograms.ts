/**
 * Shared "generate the machine program(s) and pre-flight them" routine —
 * routed exactly as the app export button routes: rotary wrap → one wrapped
 * program; a job on several sheets or boards → a program for each sheet with
 * something to cut; double-sided flip → side A (+ registration pins) and side B;
 * otherwise one flat program (which generateGCode itself dispatches to the
 * laser generator for laser machines). Every program is run through the
 * Apollo pre-flight lint with its matching context.
 *
 * Browser-safe on purpose: the paste-import checker (src/io/aiCheck.ts) uses
 * it so the import check says exactly what the export lint would say, and the
 * headless CLI/MCP core (cli/core.ts) wraps it with its Node-only concerns
 * (fs, font registration, schema compilation).
 */

import { isFontResolvable } from "../core/fontManager";
import type { CADDocument } from "../model/document";
import { TextEntity } from "../model/entities";
import { generateFlipPrograms } from "./flip";
import { type GCodeOptions, generateGCode, generateInlayPrograms } from "./gcode";
import { generateRotaryProgram } from "./klein";
import { fitLineLength } from "./lineLength";
import { buildLintContext, type LintFinding, lintGCode } from "./lint";
import { offEverySheet, onSeveralSheets, sheetDocument, sheetRects, sheetScope } from "./nest/nestSheets";

export interface PostedProgram {
  /** Suggested output filename (e.g. "part-sideA.nc"). */
  name: string;
  gcode: string;
  lint: LintFinding[];
}

export interface PostResult {
  programs: PostedProgram[];
  /** Generator advisories (rotary wrap setup, flip setup, missing fonts). */
  warnings: string[];
}

/**
 * Generate the machine program(s) for an already-loaded document. Throws when
 * the document has no CAM operations, and for a two-sided or inlay job on several
 * sheets, which has no program that would be right.
 */
export function postPrograms(
  doc: CADDocument,
  baseName: string,
  opts: GCodeOptions = {},
): PostResult {
  if (doc.operations.length === 0) {
    throw new Error("The file has no CAM operations — nothing to post.");
  }

  const warnings: string[] = [];
  for (const e of doc.entities) {
    if (e instanceof TextEntity && !isFontResolvable(e.fontId)) {
      warnings.push(
        `text "${e.text}" uses unavailable font "${e.fontId}" and is OMITTED from the G-code`,
      );
    }
  }

  const programs: PostedProgram[] = [];
  // One set of lint options for every program, so a context cannot miss one.
  const lintOpts = {
    bed: opts.bed,
    clampCeiling: opts.clampCeiling,
    toolChangerAssumed: opts.toolChangerAssumed,
    motion: opts.motion,
    tufting: opts.tufting,
  };
  const isRotary = doc.isRotary;
  const hasBottom = !!doc.flip && doc.operations.some((op) => (op.face ?? "top") === "bottom");
  const hasInlay = doc.operations.some((op) => op.type === "inlay");

  if (isRotary) {
    const { program, warnings: w } = generateRotaryProgram(doc, opts);
    warnings.push(...w);
    programs.push({
      name: `${baseName}-rotary.nc`,
      gcode: program,
      lint: lintGCode(program, buildLintContext(doc, lintOpts)),
    });
  } else if (onSeveralSheets(doc)) {
    if (hasBottom || hasInlay) {
      throw new Error("Two-sided and inlay jobs can't be split into sheets yet.");
    }
    const left = offEverySheet(doc, doc.operations).length;
    if (left > 0) {
      warnings.push(
        `${left} shape${left === 1 ? " lies" : "s lie"} on no sheet and ${left === 1 ? "is" : "are"} OMITTED from the G-code`,
      );
    }
    sheetRects(doc).forEach((_, k) => {
      const sheet = sheetDocument(doc, k);
      if (sheet.operations.length === 0) return;
      const gcode = generateGCode(sheet.operations, sheet, opts);
      programs.push({
        name: `${baseName}-${sheetScope(doc, k)}.nc`,
        gcode,
        lint: lintGCode(gcode, buildLintContext(sheet, lintOpts)),
      });
    });
  } else if (hasBottom) {
    const flip = doc.flip!;
    const { sideA, sideB, warnings: w, hasPins } = generateFlipPrograms(doc, opts);
    warnings.push(...w);
    programs.push({
      name: `${baseName}-sideA.nc`,
      gcode: sideA,
      lint: lintGCode(
        sideA,
        buildLintContext(doc, {
          ...lintOpts,
          ...(hasPins ? { extraDepthBelowBottom: flip.pinDepth } : {}),
        }),
      ),
    });
    if (sideB) {
      programs.push({
        name: `${baseName}-sideB.nc`,
        gcode: sideB,
        lint: lintGCode(sideB, buildLintContext(doc, lintOpts)),
      });
    }
  } else if (hasInlay) {
    const { female, male } = generateInlayPrograms(doc.operations, doc, opts);
    programs.push({
      name: `${baseName}-female.nc`,
      gcode: female,
      lint: lintGCode(female, buildLintContext(doc, lintOpts)),
    });
    programs.push({
      name: `${baseName}-male.nc`,
      gcode: male,
      lint: lintGCode(male, buildLintContext(doc, lintOpts)),
    });
  } else {
    const gcode = generateGCode(doc.operations, doc, opts);
    programs.push({
      name: `${baseName}.nc`,
      gcode,
      lint: lintGCode(gcode, buildLintContext(doc, lintOpts)),
    });
  }

  // Linted as generated (the lint reads the generators' one-line comments), then
  // capped for the controller, the same as the app's download and send paths.
  return { programs: programs.map((p) => ({ ...p, gcode: fitLineLength(p.gcode) })), warnings };
}
