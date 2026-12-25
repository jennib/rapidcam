/**
 * The renderer's side of the desktop app (`electron/preload.cts`).
 *
 * In a browser `window.rcamDesktop` is absent and everything here is a no-op, so
 * the web build carries this file without behaving any differently.
 *
 * File → Open and Save already work in the desktop app unchanged — Electron is
 * Chromium, and Chromium has the File System Access pickers. What the web has
 * no path for is a file the OPERATING SYSTEM opens (double-click, "Open with"):
 * that arrives as a path, and there is no way to turn a path into a real
 * `FileSystemFileHandle`. {@link pathFileHandle} is a stand-in with the three
 * members `ProjectManager` actually calls, so Save and autosave write back to
 * that file exactly as they do to one picked in the dialog.
 */

import type { UpdateMethod, UpdateProgress, UpdateResult } from "../../electron/updater";

export type { UpdateFailure } from "../../electron/updater";

export interface DesktopBridge {
  platform: string;
  onOpenFile(cb: (file: { path: string; name: string; text: string }) => void): void;
  readFile(path: string): Promise<string>;
  writeFile(path: string, text: string): Promise<void>;
  /**
   * The rcamhub sign-in's redirect, caught by the main process before it loads
   * (see electron/main.ts). Receives the query string; returns an unsubscribe.
   */
  onOAuthCallback?(cb: (search: string) => void): () => void;
  /**
   * Facts about this install that only the main process knows. `store`: this is
   * the Microsoft Store (MSIX) build. `update`: how this copy installs a new
   * version. Optional: shells before 2.0.1 don't have it.
   */
  appInfo?(): Promise<{ store: boolean; update?: UpdateMethod }>;
  /** Updating from inside the app (electron/updater.ts). */
  updates?: {
    /** Fetch this version for this machine and check it. Resolves when it is ready to install. */
    download(version: string): Promise<UpdateResult>;
    cancel(): Promise<void>;
    /** Start the install and close the app. Does NOT ask about unsaved work. */
    install(): Promise<UpdateResult>;
    onProgress(cb: (p: UpdateProgress) => void): () => void;
    /** The version the Microsoft Store has, or null. Rejects when it can't be reached. */
    storeVersion(): Promise<string | null>;
    /** The Store app, on RapidCAM's page. */
    openStore(): Promise<void>;
  };
}

declare global {
  interface Window {
    rcamDesktop?: DesktopBridge;
  }
}

/** The bridge when running inside the desktop app, otherwise null. */
export function desktopBridge(): DesktopBridge | null {
  return typeof window !== "undefined" ? (window.rcamDesktop ?? null) : null;
}

/**
 * A `FileSystemFileHandle` stand-in for a file on disk the desktop shell opened.
 *
 * Covers `name`, `kind`, `getFile()` and `createWritable()` (buffered: nothing
 * is written until `close()`, so a failed serialise never truncates the file).
 * It has no `queryPermission` — `ProjectManager.canWriteTo` reads that as
 * "unrestricted", which is true: the main process only accepts writes to paths
 * it opened itself.
 */
export function pathFileHandle(
  bridge: DesktopBridge,
  path: string,
  name: string,
): FileSystemFileHandle {
  const handle = {
    kind: "file" as const,
    name,
    async getFile(): Promise<File> {
      return new File([await bridge.readFile(path)], name, { type: "application/json" });
    },
    async createWritable() {
      const parts: string[] = [];
      return {
        async write(data: unknown): Promise<void> {
          if (typeof data !== "string") throw new TypeError("RapidCAM desktop: text writes only");
          parts.push(data);
        },
        async close(): Promise<void> {
          await bridge.writeFile(path, parts.join(""));
        },
        async abort(): Promise<void> {
          parts.length = 0;
        },
      };
    },
    async isSameEntry(other: unknown): Promise<boolean> {
      return other === handle;
    },
  };
  return handle as unknown as FileSystemFileHandle;
}

/**
 * Route files the OS opens into `open`. Call once, after the app is built; the
 * main process holds anything that arrived earlier (a launch by double-click)
 * until this subscribes.
 */
export function installDesktopFileOpen(
  open: (text: string, name: string, handle: FileSystemFileHandle) => Promise<unknown>,
): void {
  const bridge = desktopBridge();
  if (!bridge) return;
  bridge.onOpenFile(({ path, name, text }) => {
    void open(text, name, pathFileHandle(bridge, path, name));
  });
}
