import type { GCodeOptions } from "../../cam/gcode";
import {
  getArcTolerance,
  getBed,
  getCustomGcode,
  getHasToolChanger,
  getMachineHasCoolant,
  getPostFor,
  getRotaryAxisWord,
} from "../../core/prefs";
import type { CADDocument } from "../../model/document";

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
  return {
    customStart: g.start,
    customEnd: g.end,
    coolantSupported: getMachineHasCoolant(),
    postProcessor: getPostFor(doc.isLaser ? "laser" : "mill"),
    hasToolChanger: getHasToolChanger(),
    rotaryAxisWord: getRotaryAxisWord(),
    arcTolerance: getArcTolerance(),
    bed: getBed(),
  };
}
