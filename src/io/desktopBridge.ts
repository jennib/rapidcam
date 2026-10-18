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

import type { AiReply, AiRequest } from "../../electron/aiRequest";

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
   * the Microsoft Store (MSIX) build, which the Store updates itself, so the
   * update notice stays quiet. Optional: shells before 2.0.1 don't have it.
   */
  appInfo?(): Promise<{ store: boolean }>;
  /**
   * The AI planner (Suggest Toolpaths → Refine with AI). The key lives in the main
   * process and is never returned. Absent in shells built before it: the page then
   * does not offer the feature.
   */
  ai?: {
    status(): Promise<{ available: boolean; configured: boolean }>;
    saveKey(key: string): Promise<void>;
    clearKey(): Promise<void>;
    suggest(body: AiRequest): Promise<AiReply>;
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
