/**
 * The whole surface the desktop shell exposes to the page, as `window.rcamDesktop`.
 *
 * CommonJS (`.cts`) because a sandboxed preload cannot be an ES module. Keep it
 * this small: every function here is something a compromised page could call,
 * and the main process re-checks each argument (see `rcam:write-file`).
 * The renderer-side type lives in `src/io/desktopBridge.ts`.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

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
  appInfo: (): Promise<{ store: boolean; update: string; systemLocale?: string }> =>
    ipcRenderer.invoke("rcam:app-info"),
  /**
   * Updating (updater.ts). The page names a version and nothing else; main decides
   * what is downloaded, checks it, and refuses a version that is not newer.
   */
  updates: {
    download: (version: string): Promise<unknown> =>
      ipcRenderer.invoke("rcam:update-download", version),
    cancel: (): Promise<void> => ipcRenderer.invoke("rcam:update-cancel"),
    /** Starts the installer, then closes the app without asking about unsaved work. */
    install: (): Promise<unknown> => ipcRenderer.invoke("rcam:update-install"),
    onProgress(cb: (p: { received: number; total: number }) => void): () => void {
      const listener = (_e: IpcRendererEvent, p: { received: number; total: number }) => cb(p);
      ipcRenderer.on("rcam:update-progress", listener);
      return () => {
        ipcRenderer.removeListener("rcam:update-progress", listener);
      };
    },
    storeVersion: (): Promise<string | null> => ipcRenderer.invoke("rcam:store-version"),
    openStore: (): Promise<void> => ipcRenderer.invoke("rcam:open-store"),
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
