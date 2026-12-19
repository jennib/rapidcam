import type { GCodeOptions } from "../../cam/gcode";
import type { TimeEstimateOptions } from "../../cam/timeEstimate";
import {
  getArcTolerance,
  getBed,
  getClampCeiling,
  getCustomGcode,
  getHasToolChanger,
  isToolChangerAssumed,
  getMachineHasCoolant,
  getMotion,
  getPauseAtManualToolChange,
  getPostFor,
  getRotaryAxisWord,
  getTuftMachine,
} from "../../core/prefs";
import { findPluginController } from "../../cam/postprocessors/controllers";
import type { CADDocument } from "../../model/document";

/**
 * What the run-time estimate should know about the machine. The single place the
 * rule "a laser program is not timed with the mill's speeds" lives, so that the
 * header comment, the op cards and the export screen cannot disagree about it.
 *
 * Every UI caller of `estimateGCodeTime` goes through this — a call that passes
 * nothing silently times the job as a constant-feed ballpark whatever Machine
 * Settings says, and nothing reddens when it does. `test/estimateCallers.test.ts`
 * walks the callers to keep it that way.
 */
export function estimateOptsFromPrefs(doc: CADDocument): TimeEstimateOptions {
  // The motion settings describe the MILL; a laser or a tufting gun is usually
  // a different machine, so it is timed as the constant-feed ballpark.
  return { motion: doc.isLaser || doc.isTufting ? null : getMotion() };
}

/**
 * The machine's contribution to a generated program. Everything here is
 * machine configuration read from the local profile, never from the document.
 *
 * Its own small module, not a function inside `camExportService.ts`: the Export button
 * (through `CamExportService.gcodeOpts`) and `ProjectManager.postCurrentFile` — the desktop
 * MCP live server's `post_gcode` tool — both need exactly these options, and
 * `ProjectManager` imports this without dragging in the whole CAM export service, which it
 * used to `import()` dynamically to the same end (and which the bundler reported as an
 * ineffective dynamic import, because the camBar imports the service statically anyway).
 */
export function gcodeOptionsFromPrefs(doc: CADDocument): GCodeOptions {
  const g = getCustomGcode();
  const post = getPostFor(doc.isLaser ? "laser" : "mill");
  return {
    customStart: g.start,
    customEnd: g.end,
    coolantSupported: getMachineHasCoolant(),
    postProcessor: post,
    // A post plugin can say its controller ignores M6: then every change is a manual one.
    hasToolChanger: getHasToolChanger() && (findPluginController(post)?.dialect.toolChanger ?? true),
    toolChangerAssumed: isToolChangerAssumed(),
    pauseAtManualToolChange: getPauseAtManualToolChange(),
    rotaryAxisWord: getRotaryAxisWord(),
    arcTolerance: getArcTolerance(),
    bed: getBed(),
    motion: estimateOptsFromPrefs(doc).motion,
    // A laser has no Z, so there is nothing to lift over.
    clampCeiling: doc.isLaser ? null : getClampCeiling(),
    // Only a tufting program reads it; carried only there, so editing the gun's
    // settings doesn't re-post every mill and laser backplot.
    ...(doc.isTufting ? { tufting: getTuftMachine() } : {}),
  };
}
