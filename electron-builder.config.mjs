/**
 * electron-builder config for the desktop app — the MAIN build.
 *
 *   Windows  x64 + arm64            NSIS installer
 *   macOS    universal (Intel + Apple Silicon), macOS 13 Ventura or newer
 *   Linux    x64 + arm64            AppImage + .deb
 *
 * Macs on macOS 12 Monterey get the separate legacy build in
 * `electron-builder.legacy-mac.config.mjs`, pinned to the last Electron that
 * runs there. The two MUST stay distinguishable by name: installed copies pick
 * their update by it (electron/updater.ts `assetName`), and offering this build
 * to a Monterey Mac installs an app macOS then refuses to open.
 * `test/desktopBuild.test.ts` guards both floors against the Electron version.
 */

/** macOS floor for this build. Must match what the packaged Electron requires — see the test. */
export const MAC_MIN_SYSTEM_VERSION = "13.0";

/** @type {import("electron-builder").Configuration} */
export const base = {
  // Reverse-DNS of rapidcam.app. It was "com.rcamhub.rcam" in pre-release test
  // builds; changing it makes a new app rather than an upgrade, which is only
  // acceptable because nothing had been released under the old id.
  appId: "app.rapidcam.desktop",
  productName: "RapidCAM",
  copyright: "Copyright © 2026 Tutti Studios",
  directories: { output: "release", buildResources: "build" },
  // The web build is self-contained (Vite bundles every dependency), so the
  // package needs only it and the shell — not node_modules.
  //
  // `mcpLive.js` is the dev-only live MCP server: an unauthenticated 127.0.0.1 listener that
  // `main.ts` loads only when `!app.isPackaged`, and which needs packages from node_modules
  // that are not shipped. Leaving it out means a future change that loosens that condition
  // fails on a missing file, instead of quietly starting a server in a shipped build.
  // `test/desktopShellImports.test.ts` holds the rest of the line: nothing the shell loads
  // statically may need a package, or a file left out here.
  files: [
    "dist/**",
    "!dist/**/*.map",
    "dist-electron/**",
    "!dist-electron/mcpLive.js",
    "package.json",
    "!node_modules/**",
  ],
  // Nothing from node_modules is packaged, so nothing native needs rebuilding.
  npmRebuild: false,
  asar: true,
  fileAssociations: [
    {
      ext: "rcam",
      name: "RapidCAM Project",
      description: "RapidCAM Project",
      mimeType: "application/x-rcam+json",
      role: "Editor",
    },
  ],
  // No feed file: the app finds its own update on the release (electron/updater.ts).
  publish: null,
};

/** @type {import("electron-builder").Configuration} */
export default {
  ...base,
  // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder expands ${…} macros itself; a JS template would expand them first, to nothing.
  artifactName: "RapidCAM-${version}-${os}-${arch}.${ext}",
  mac: {
    target: [
      { target: "dmg", arch: ["universal"] },
      { target: "zip", arch: ["universal"] },
    ],
    category: "public.app-category.graphics-design",
    minimumSystemVersion: MAC_MIN_SYSTEM_VERSION,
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
  win: {
    target: [{ target: "nsis", arch: ["x64", "arm64"] }],
  },
  nsis: {
    // RapidCAM's own panel and header in place of NSIS's stock blue ones.
    // Rendered by `npm run desktop:icon`; BMP because that is all NSIS reads.
    installerSidebar: "build/installerSidebar.bmp",
    uninstallerSidebar: "build/installerSidebar.bmp",
    installerHeader: "build/installerHeader.bmp",
    // One installer per architecture (~107 MB each). Left on, electron-builder
    // ALSO emits a combined x64+arm64 installer that is twice the size.
    buildUniversalInstaller: false,
    oneClick: false,
    allowToChangeInstallationDirectory: true,
  },
  linux: {
    target: [
      { target: "AppImage", arch: ["x64", "arm64"] },
      { target: "deb", arch: ["x64", "arm64"] },
    ],
    category: "Graphics",
    // The contact CODE_OF_CONDUCT.md already publishes; a .deb must name a maintainer.
    maintainer: "RapidCAM <jenni.b@gmail.com>",
  },
};
