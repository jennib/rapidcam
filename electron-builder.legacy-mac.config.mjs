/**
 * electron-builder config for the LEGACY macOS build: macOS 12 Monterey.
 *
 * Electron 44 raised its macOS floor to 13 Ventura (following Chromium 151).
 * 2015–2016 Intel Macs cannot go past Monterey, so this build packages the
 * same app on the last Electron line that still runs there. Only the shell
 * differs — `dist/` is identical — but the app code must therefore keep
 * working on that Chromium, and the shell (`electron/main.ts`) must not use an
 * Electron API newer than this line.
 *
 * KNOWN COST: once this Electron line leaves Electron's support window it gets
 * no Chromium security fixes. The app loads only its own bundled pages, which
 * narrows that, but it does not remove it. Decide at that point whether to
 * keep shipping this build.
 *
 * Same `appId` as the main build on purpose: a user who later upgrades macOS
 * and installs the main build keeps their autosave, recents and settings.
 */
import { base } from "./electron-builder.config.mjs";

/**
 * The last Electron line whose macOS floor is 12 Monterey. Dependabot reads
 * package.json, so it cannot see this string: when an Electron advisory lands on
 * the main build, check its fixed versions for this line by hand.
 */
export const LEGACY_ELECTRON_VERSION = "43.8.7";
export const LEGACY_MAC_MIN_SYSTEM_VERSION = "12.0";

/** @type {import("electron-builder").Configuration} */
export default {
  ...base,
  electronVersion: LEGACY_ELECTRON_VERSION,
  // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder expands ${…} macros itself; a JS template would expand them first, to nothing.
  artifactName: "RapidCAM-${version}-mac-legacy-macos12-${arch}.${ext}",
  mac: {
    target: [
      { target: "dmg", arch: ["universal"] },
      { target: "zip", arch: ["universal"] },
    ],
    category: "public.app-category.graphics-design",
    minimumSystemVersion: LEGACY_MAC_MIN_SYSTEM_VERSION,
    // Ad-hoc signed ("-"), because there is no Apple Developer ID yet. Unsigned,
    // an Apple Silicon Mac reports the download as "damaged and can't be
    // opened", with no way past it short of Terminal; ad-hoc signed, it is the
    // ordinary "Apple could not verify…" with Open Anyway in Privacy & Security.
    // Hardened runtime OFF with it: electron-builder documents that hardened
    // runtime + ad-hoc rejects Electron's pre-signed frameworks and the app
    // fails to launch. Hardened runtime only matters for notarisation, which
    // needs the Developer ID anyway — turn it back on together with that.
    identity: "-",
    hardenedRuntime: false,
  },
};
