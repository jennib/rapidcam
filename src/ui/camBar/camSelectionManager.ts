import { tPlural } from "../../i18n";

/**
 * Toolpath Multi-Selection Manager.
 * Tracks transient selection of operations for combined/batch export workflows.
 */
export class CamSelectionManager {
  readonly selectedOpIds = new Set<string>();
  private exportSelBtn: HTMLButtonElement | null = null;
  private sendSelBtn: HTMLButtonElement | null = null;

  syncWithLiveOps(liveOpIds: Set<string>): void {
    for (const id of [...this.selectedOpIds]) {
      if (!liveOpIds.has(id)) this.selectedOpIds.delete(id);
    }
    this.updateButton();
  }

  toggle(id: string, selected: boolean): void {
    if (selected) this.selectedOpIds.add(id);
    else this.selectedOpIds.delete(id);
    this.updateButton();
  }

  clear(): void {
    this.selectedOpIds.clear();
    this.updateButton();
  }

  createButton(
    container: HTMLElement,
    onExport: (selectedIds: Set<string>) => void,
  ): HTMLButtonElement {
    // Export a chosen subset of toolpaths into a single file (e.g. all the ops
    // that share a tool). Appears only when ≥1 toolpath is checked.
    const exportSelBtn = document.createElement("button");
    exportSelBtn.className = "cam-add-btn cam-export-sel-btn";
    exportSelBtn.style.cssText = "width:100%;margin-top:6px;display:none;";
    exportSelBtn.addEventListener("click", () => onExport(this.selectedOpIds));
    this.exportSelBtn = exportSelBtn;
    container.appendChild(exportSelBtn);
    this.updateButton();
    return exportSelBtn;
  }

  /**
   * Send the same chosen subset straight to the machine — the sender apps or
   * USB — instead of to a file. Re-running one pass, or cutting the ops for the
   * tool that is in the spindle now, should not mean downloading a file and
   * loading it by hand. Shown and hidden with the export button.
   */
  createSendButton(
    container: HTMLElement,
    onSend: (selectedIds: Set<string>) => void,
  ): HTMLButtonElement {
    const sendSelBtn = document.createElement("button");
    sendSelBtn.className = "cam-add-btn cam-send-sel-btn";
    sendSelBtn.style.cssText = "width:100%;margin-top:6px;display:none;";
    sendSelBtn.addEventListener("click", () => onSend(this.selectedOpIds));
    this.sendSelBtn = sendSelBtn;
    container.appendChild(sendSelBtn);
    this.updateButton();
    return sendSelBtn;
  }

  updateButton(): void {
    const n = this.selectedOpIds.size;
    if (this.exportSelBtn) {
      this.exportSelBtn.style.display = n > 0 ? "" : "none";
      this.exportSelBtn.textContent = tPlural("cam.exportSelected", n);
    }
    if (this.sendSelBtn) {
      this.sendSelBtn.style.display = n > 0 ? "" : "none";
      this.sendSelBtn.textContent = tPlural("cam.sendSelected", n);
    }
  }
}
