/** openFile's words in the reader's language (see OpenFileText in io/fileio). */

import { t } from "../i18n";
import type { OpenFileText } from "../io/fileio";

export function localizedOpenFileText(): OpenFileText {
  return {
    pickerDescription: t("project.pickerDescription"),
    notRcam: t("project.openNotRcam"),
    unreadable: t("project.openUnreadable"),
  };
}
