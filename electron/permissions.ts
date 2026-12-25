/**
 * Which browser permissions the desktop app grants. Electron answers every permission
 * request, and with no handler it grants all of them: a page that got script into it
 * could ask for the camera, the location or notifications and be given them. So the
 * app grants only what its own code asks for. The list was found by grepping `src/`
 * for the APIs that raise each permission:
 *
 *   serial                     `navigator.serial`, the Web Serial machine connection
 *                              (src/io/webserial.ts)
 *   fullscreen                 `requestFullscreen()`, View ▸ Full screen
 *                              (src/ui/topBar.ts, src/ui/viewMenu.ts)
 *   clipboard-sanitized-write  `navigator.clipboard.writeText()`, copying G-code and
 *                              snippets (src/ui/clipboard.ts, src/ui/helpDialog.ts)
 *   fileSystem                 `showOpenFilePicker()` and `showSaveFilePicker()`: File ▸
 *                              Open, Save, Save As and Save My Setup (src/io/fileio.ts,
 *                              src/io/projectManager.ts, src/ui/setupFileDialog.ts).
 *                              Only a file the OS opens (double-click) goes through
 *                              `desktopBridge.ts` instead. It covers files the user
 *                              picked in the system dialog; a folder is refused.
 *
 * Not granted, because nothing here asks for them: `notifications`, `geolocation`,
 * `media`, `clipboard-read`, `pointerLock`, `keyboardLock`, `openExternal`. Adding one
 * is a deliberate change, and the test pins this list.
 *
 * Serial needs no standing grant here: `setDevicePermissionHandler` in main.ts refuses
 * it, so a port is usable only once the user has picked it in the chooser.
 */
import { isAppUrl } from "./appOrigin.js";

export const APP_PERMISSIONS: readonly string[] = [
  "serial",
  "fullscreen",
  "clipboard-sanitized-write",
  "fileSystem",
];

/**
 * Whether the app may use `permission` when requested from `url`. `url` is the
 * requesting page (the window's own URL for a request, the requesting origin for a
 * check). Anything from another origin, such as the sign-in popup, is refused even for
 * a listed permission. `details` is what Electron says about a `fileSystem` request.
 */
export function appMayUse(
  permission: string,
  url: string,
  details?: object,
): boolean {
  if (details && "isDirectory" in details && details.isDirectory) return false;
  return isAppUrl(url) && APP_PERMISSIONS.includes(permission);
}
