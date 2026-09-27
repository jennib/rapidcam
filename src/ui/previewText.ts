/** The 3D preview's words in the reader's language (see PreviewText in cam/webglPreview). */

import type { PreviewText } from "../cam/webglPreview";
import { t } from "../i18n";
import { getToolTypeLabel } from "./modelLabels";

export function localizedPreviewText(): PreviewText {
  return {
    noMaterial: t("preview3d.noMaterial"),
    addToolpathLaser: t("preview3d.addToolpathLaser"),
    addToolpathMill: t("preview3d.addToolpathMill"),
    resetView: t("preview3d.resetView"),
    noWebgl2: t("preview3d.noWebgl2"),
    contextRestoring: t("preview3d.contextRestoring"),
    contextLost: t("preview3d.contextLost"),
    laser: t("preview3d.laser"),
    toolType: getToolTypeLabel,
  };
}
