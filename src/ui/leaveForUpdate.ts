/**
 * Before an update closes or reloads RapidCAM: is it safe to, and what about the
 * unsaved work? One place, for the desktop installer, the Store and the web tab.
 */
import { t } from "../i18n";
import { serialEngine } from "../io/webserial";
import { showError } from "./errorNotice";
import { choiceDialog } from "./modal";

/** What this needs of `ProjectManager`. */
export interface OpenProject {
  readonly isDirty: boolean;
  readonly currentFileName: string;
  fileSave(): Promise<void>;
  flushAutosave(): Promise<void>;
}

/** A browser without a save picker saves by downloading; let that start before the page goes. */
const DOWNLOAD_START_MS = 1500;

/**
 * True when RapidCAM may close now. Asks only when there is something to lose, and
 * false whenever the work is not where the user said it should go: Cancel, a save
 * picker closed without choosing, a save that failed (which has said so itself).
 *
 * Never while a program is being sent over USB. Closing the page stops the sender
 * in the middle of a cut, with the spindle turning.
 */
export async function readyToLeave(
  project: OpenProject,
  words: { title: string; saveAndGo: string; goWithoutSaving: string },
): Promise<boolean> {
  if (jobRunning()) return false;
  if (!project.isDirty) return true;

  const choice = await choiceDialog({
    title: words.title,
    message: t("update.unsaved", {
      name: project.currentFileName,
      restore: t("welcome.restoreDraft"),
    }),
    choices: [
      { value: "go", label: words.goWithoutSaving },
      { value: "save", label: words.saveAndGo, primary: true },
    ],
  });
  if (choice === null) return false;
  if (choice === "save") {
    await project.fileSave();
    if (project.isDirty) return false;
    if (!("showSaveFilePicker" in window)) {
      await new Promise((r) => setTimeout(r, DOWNLOAD_START_MS));
    }
  } else {
    // What the dialog promised: the start screen's "Restore Unsaved Draft".
    await project.flushAutosave();
  }
  // The dialogs were open for as long as the user liked.
  return !jobRunning();
}

function jobRunning(): boolean {
  if (!serialEngine.isStreamActive()) return false;
  showError(t("update.jobRunning"));
  return true;
}
