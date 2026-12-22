import type { MaterialApplied } from "../cam/applyMaterial";
import { MATERIAL_IDS, type MaterialId } from "../cam/materials";
import type { ToolDef } from "../cam/types";
import { t, tPlural } from "../i18n";

const KEY: Record<MaterialId, string> = {
  softwood: "projectSettings.materialSoftwood",
  hardwood: "projectSettings.materialHardwood",
  plastic: "projectSettings.materialPlastic",
  aluminium: "projectSettings.materialAluminium",
};

/** A material group's name in the reader's language. */
export function materialLabel(id: MaterialId): string {
  return t(KEY[id]);
}

/**
 * Fill a `<select>` with "Not set" and every material, valued by id ("" = not
 * set). One builder for Project Settings and New Project, so the two lists
 * cannot drift apart.
 */
export function fillMaterialSelect(sel: HTMLSelectElement, value: MaterialId | undefined): void {
  sel.replaceChildren();
  const none = document.createElement("option");
  none.value = "";
  none.textContent = t("projectSettings.materialNotSet");
  sel.appendChild(none);
  for (const id of MATERIAL_IDS) {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = materialLabel(id);
    sel.appendChild(o);
  }
  sel.value = value ?? "";
}

function toolName(tool: ToolDef): string {
  return typeof tool.number === "number" ? `T${tool.number} ${tool.name}` : tool.name;
}

/**
 * What choosing `material` did, in a sentence or three, or null when there is
 * nothing to say (back to Not set). `jobOps` is how many toolpaths the job has.
 */
export function materialAppliedNotice(
  material: MaterialId | undefined,
  applied: MaterialApplied,
  jobOps: number,
): string | null {
  if (!material) return null;
  const name = materialLabel(material);
  if (jobOps === 0) return t("projectSettings.materialForNewToolpaths", { material: name });
  const parts: string[] = [];
  parts.push(
    applied.ops.length > 0
      ? tPlural("projectSettings.materialApplied", applied.ops.length, { material: name })
      : t("projectSettings.materialNoneApplied", { material: name }),
  );
  if (applied.formulaDepth.length > 0)
    parts.push(tPlural("projectSettings.materialFormulaDepth", applied.formulaDepth.length));
  if (applied.uncovered.length > 0)
    parts.push(t("projectSettings.materialUncovered", { tools: applied.uncovered.map(toolName).join(", ") }));
  // Its own sentence: these DO have published numbers, once their flute count is known.
  if (applied.noFlutes.length > 0)
    parts.push(t("projectSettings.materialNoFlutes", { tools: applied.noFlutes.map(toolName).join(", ") }));
  if (applied.unlinked.length > 0)
    parts.push(tPlural("projectSettings.materialUnlinked", applied.unlinked.length));
  return parts.join(" ");
}
