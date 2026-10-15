/**
 * The modifier key a person's machine shows: ⌘ on a Mac, Ctrl everywhere else.
 *
 * Shortcut text is written once, as `Mod+Z`, and {@link withMod} turns it into the
 * label this platform uses. The key handling does not change: `matchesBinding`
 * already accepts Ctrl OR Cmd, so only what the screen SAYS is platform specific. A gesture hint such as "hold Ctrl to skip snapping" is not a chord and
 * is never rewritten, because the tools read `ev.ctrlKey` alone.
 */

import { desktopBridge } from "../io/desktopBridge";

/** True on a Mac: the desktop app reports it, and a browser says so in its platform string. */
export function isMacPlatform(): boolean {
  const bridge = desktopBridge();
  if (bridge?.platform) return bridge.platform === "darwin";
  if (typeof navigator === "undefined") return false;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";
  return /mac/i.test(platform);
}

/**
 * Rewrites every `Mod+<key>` chord in `text` for this platform. On a Mac the
 * modifier is a glyph and the Shift glyph is set before the key, as macOS menus
 * show it: `Mod+Shift+J` → `⌘⇧J`. Elsewhere it is `Ctrl+Shift+J`.
 */
export function withMod(text: string): string {
  if (!isMacPlatform()) return text.replace(/Mod\+/g, "Ctrl+");
  return text.replace(/Mod\+(?:Shift\+)?([A-Za-z0-9]+)/g, (chord) => {
    const shift = chord.includes("Shift+") ? "⇧" : "";
    const key = chord.slice(chord.lastIndexOf("+") + 1);
    return `⌘${shift}${key}`;
  });
}
