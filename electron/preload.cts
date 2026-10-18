/**
 * The whole surface the desktop shell exposes to the page, as `window.rcamDesktop`.
 *
 * CommonJS (`.cts`) because a sandboxed preload cannot be an ES module. Keep it
 * this small: every function here is something a compromised page could call,
 * and the main process re-checks each argument (see `rcam:write-file`).
 * The renderer-side type lives in `src/io/desktopBridge.ts`.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { AiReply, AiRequest } from "./aiRequest.js";

interface OpenedFile {
  path: string;
  name: string;
  text: string;
}

contextBridge.exposeInMainWorld("rcamDesktop", {
  platform: process.platform,
  /** Subscribe to files the OS asks us to open, then tell main it may deliver them. */
  onOpenFile(cb: (file: OpenedFile) => void): void {
    ipcRenderer.on("rcam:open-file", (_e: IpcRendererEvent, file: OpenedFile) => cb(file));
    void ipcRenderer.invoke("rcam:renderer-ready");
  },
  readFile: (path: string): Promise<string> => ipcRenderer.invoke("rcam:read-file", path),
  writeFile: (path: string, text: string): Promise<void> =>
    ipcRenderer.invoke("rcam:write-file", path, text),
  /** Read-only facts about this install (e.g. the Store build, host OS locale). */
  appInfo: (): Promise<{ store: boolean; systemLocale?: string }> =>
    ipcRenderer.invoke("rcam:app-info"),
  /**
   * The AI planner. The key stays in the main process: the page can learn whether
   * one is saved, save or remove it, and ask for a suggestion, but never read it.
   */
  ai: {
    status: (): Promise<{ available: boolean; configured: boolean }> =>
      ipcRenderer.invoke("rcam:ai-status"),
    saveKey: (key: string): Promise<void> => ipcRenderer.invoke("rcam:ai-save-key", key),
    clearKey: (): Promise<void> => ipcRenderer.invoke("rcam:ai-clear-key"),
    suggest: (body: AiRequest): Promise<AiReply> => ipcRenderer.invoke("rcam:ai-suggest", body),
  },
  /** The rcamhub sign-in's redirect query, caught by main. Returns an unsubscribe. */
  onOAuthCallback(cb: (search: string) => void): () => void {
    const listener = (_e: IpcRendererEvent, search: string) => cb(String(search));
    ipcRenderer.on("rcam:oauth-callback", listener);
    return () => {
      ipcRenderer.removeListener("rcam:oauth-callback", listener);
    };
  },
});
