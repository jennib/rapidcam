// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import mainConfig, { MAC_MIN_SYSTEM_VERSION } from "../electron-builder.config.mjs";
import storeConfig, { STORE_IDENTITY, STORE_MIN_WINDOWS } from "../electron-builder.store.config.mjs";
import { SUPPORTED_LOCALES, type SupportedLocale } from "../src/i18n/types";
import legacyConfig, {
  LEGACY_ELECTRON_VERSION,
  LEGACY_MAC_MIN_SYSTEM_VERSION,
} from "../electron-builder.legacy-mac.config.mjs";
import pkg from "../package.json" with { type: "json" };
import {
  type DesktopBridge,
  installDesktopFileOpen,
  pathFileHandle,
} from "../src/io/desktopBridge";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The desktop app (Electron) — what can go wrong without anything else reddening.
 */

/**
 * The oldest macOS each Electron major runs on, from Electron's release notes.
 *
 * This table is the guard against the failure that bites Electron apps on
 * upgrade: bump Electron, leave `minimumSystemVersion` where it was, and macOS
 * happily INSTALLS the new build on a Mac it cannot run on — the app then
 * refuses to open, and the user is left with nothing that launches. An
 * unlisted major fails the test on purpose: look the floor up, add the row.
 */
const ELECTRON_MAC_FLOOR: Record<number, string> = {
  43: "12.0", // last line for macOS 12 Monterey
  44: "13.0", // Chromium 151 raised the floor to Ventura
  45: "13.0", // unchanged: 44's notes require Ventura "for v44.0.0 and higher"; 45 drops only 32-bit, which we never shipped
};

const major = (v: string) => Number(v.replace(/^[^\d]*/, "").split(".")[0]);
const asNumber = (v: string) => Number.parseFloat(v);

describe("desktop packaging: macOS floors", () => {
  it("the main build declares the floor its Electron actually needs", () => {
    const electronMajor = major(pkg.devDependencies.electron);
    const floor = ELECTRON_MAC_FLOOR[electronMajor];
    expect(
      floor,
      `add Electron ${electronMajor}'s macOS floor to ELECTRON_MAC_FLOOR`,
    ).toBeDefined();
    expect(asNumber(MAC_MIN_SYSTEM_VERSION)).toBeGreaterThanOrEqual(asNumber(floor));
    expect(mainConfig.mac?.minimumSystemVersion).toBe(MAC_MIN_SYSTEM_VERSION);
  });

  it("the legacy build runs on Monterey, on an Electron that still does", () => {
    expect(LEGACY_MAC_MIN_SYSTEM_VERSION).toBe("12.0");
    expect(legacyConfig.electronVersion).toBe(LEGACY_ELECTRON_VERSION);
    const floor = ELECTRON_MAC_FLOOR[major(LEGACY_ELECTRON_VERSION)];
    expect(floor).toBeDefined();
    expect(asNumber(LEGACY_MAC_MIN_SYSTEM_VERSION)).toBeGreaterThanOrEqual(asNumber(floor));
    expect(legacyConfig.mac?.minimumSystemVersion).toBe(LEGACY_MAC_MIN_SYSTEM_VERSION);
  });

  it("the legacy build is genuinely older — otherwise it is a second copy of the main build", () => {
    expect(major(LEGACY_ELECTRON_VERSION)).toBeLessThan(major(pkg.devDependencies.electron));
    expect(asNumber(LEGACY_MAC_MIN_SYSTEM_VERSION)).toBeLessThan(asNumber(MAC_MIN_SYSTEM_VERSION));
  });

  it("the two builds can never be mistaken for each other by name", () => {
    // An update feed or download page that picks by name must not serve the
    // Ventura build to a Monterey Mac.
    expect(legacyConfig.artifactName).not.toBe(mainConfig.artifactName);
    expect(legacyConfig.artifactName).toContain("macos12");
  });

  it("every Mac build is ad-hoc signed, with hardened runtime OFF", () => {
    // Unsigned (the first v2.0.0 build: "skipped macOS application code
    // signing"), Apple Silicon reports the app as damaged. Ad-hoc WITH hardened
    // runtime fails to launch — electron-builder's own docs say so. Both halves
    // or neither; flip hardenedRuntime back on only with a real Developer ID.
    for (const cfg of [mainConfig, legacyConfig]) {
      expect(cfg.mac?.identity).toBe("-");
      expect(cfg.mac?.hardenedRuntime).toBe(false);
    }
  });

  it("every Mac build is universal — Intel and Apple Silicon in one download", () => {
    for (const cfg of [mainConfig, legacyConfig]) {
      const targets = cfg.mac?.target as { arch: string[] }[];
      expect(targets.length).toBeGreaterThan(0);
      for (const t of targets) expect(t.arch).toEqual(["universal"]);
    }
  });
});

describe("desktop packaging: platforms and files", () => {
  it("Windows and Linux ship for both x64 and arm64", () => {
    for (const targets of [mainConfig.win?.target, mainConfig.linux?.target]) {
      for (const t of targets as { arch: string[] }[]) {
        expect([...t.arch].sort()).toEqual(["arm64", "x64"]);
      }
    }
  });

  it("Windows ships as TWO installers — x64, plus a separate one for ARM — never a combined one", () => {
    // Decided 2026-09-24: the combined x64+arm64 installer is ~218 MB, twice
    // what nearly every user needs. electron-builder builds it by DEFAULT, so
    // dropping this flag brings it back without anything else changing.
    expect(mainConfig.nsis?.buildUniversalInstaller).toBe(false);
  });

  it("registers .rcam, so a double-click opens RapidCAM", () => {
    const assoc = mainConfig.fileAssociations as { ext: string }[];
    expect(assoc.map((a) => a.ext)).toContain("rcam");
    expect(legacyConfig.fileAssociations).toEqual(mainConfig.fileAssociations);
  });

  it("the entry point it packages is the one the shell compiles to", () => {
    const tsconfig = JSON.parse(readFileSync(join(repoRoot, "electron/tsconfig.json"), "utf8"));
    expect(pkg.main).toBe("dist-electron/main.js");
    expect(tsconfig.compilerOptions.outDir).toBe("../dist-electron");
    expect(mainConfig.files).toContain("dist-electron/**");
  });

  it("the desktop app's origin is app://rapidcam — the one the hub's CORS allow-list names", () => {
    // rcamhub lib/cors.ts TOKEN_APP_ORIGINS lists "app://rapidcam". Another host
    // here and the hub refuses every sign-in and save from the desktop app —
    // which is what shipped for one build, as "app://rcam".
    // Defined in electron/appOrigin.ts, which main.ts imports, so the permission rules and
    // the window share one definition.
    const origin = readFileSync(join(repoRoot, "electron/appOrigin.ts"), "utf8");
    expect(origin).toMatch(/export const SCHEME = "app";/);
    expect(origin).toMatch(/export const HOST = "rapidcam";/);
  });

  it("the shell entry point does not statically import unpackaged dev-only dependencies", () => {
    // electron-builder config explicitly excludes `node_modules` from the package.
    // Therefore, any static ESM imports in `electron/main.ts` must resolve only to built-in
    // Node.js modules (`node:*`) or `electron`. Dev-only modules (such as `mcpLive.ts`,
    // which depends on `@modelcontextprotocol/sdk` and `zod`) MUST be dynamically imported
    // only when `!app.isPackaged`, or the packaged installer will crash at launch with ERR_MODULE_NOT_FOUND.
    const main = readFileSync(join(repoRoot, "electron/main.ts"), "utf8");
    expect(main).not.toMatch(/^import\s+.*from\s+["']\.\/mcpLive/m);
    expect(main).toMatch(/import\(\s*["']\.\/mcpLive\.js["']\s*\)/);
  });

  it("the release workflow runs ONLY on a version tag or by hand — never on PRs or pushes", () => {
    // ~170 billed minutes a run, mostly macOS at 10x. On pull_request, or on
    // push to a branch, it would spend that on every change; a night of 20 PRs
    // already ran the account out of minutes once. The triggers are read as
    // text: a block that grows a `pull_request:` or `branches:` fails here.
    const wf = readFileSync(join(repoRoot, ".github/workflows/release.yml"), "utf8");
    const on = wf.slice(wf.indexOf("\non:"), wf.indexOf("\npermissions:"));
    expect(on).toMatch(/tags: \["v\*"\]/);
    expect(on).toMatch(/workflow_dispatch:/);
    expect(on).not.toMatch(/pull_request|branches|schedule/);
    // And it packages the SAME configs the tests above guard.
    expect(wf).toContain("electron-builder --config electron-builder.config.mjs");
    expect(wf).toContain("electron-builder --config electron-builder.legacy-mac.config.mjs --mac");
  });

  it("the web build inside the installers is given the analytics key, or the desktop app can never report", () => {
    // Vite inlines VITE_* at build time and initAnalytics() returns when the key is
    // empty. The key lived only in Vercel's env, so every installer shipped without
    // it: the consent banner asked permission for analytics, and the Microsoft Store
    // app appeared in nothing we could read (2026-10-13: 0 desktop hosts in 90 days
    // of PostHog events, against 8 Store installs). An unset secret is an empty
    // string, which is the old behaviour, so this is safe to merge before the secret
    // exists.
    const wf = readFileSync(join(repoRoot, ".github/workflows/release.yml"), "utf8");
    const start = wf.indexOf("- name: Build the web app and the desktop shell");
    expect(start, "the build step moved or was renamed").toBeGreaterThan(-1);
    const step = wf.slice(start, wf.indexOf("- name: Package", start));
    expect(step).toContain("npm run build");
    expect(step).toMatch(/VITE_POSTHOG_KEY: \$\{\{ secrets\.VITE_POSTHOG_KEY \}\}/);
  });

  it("an update does not ask again who RapidCAM is installed for", () => {
    // electron-builder includes `installer.nsh` from the build folder by its name alone, so
    // moving or renaming it, or the macro, silently brings the question back. Driven for
    // real on 2026-12-25 with and without it (electron/README.md, "Verified vs not").
    const nsh = readFileSync(join(repoRoot, mainConfig.directories?.buildResources ?? "", "installer.nsh"), "utf8");
    expect(nsh).toMatch(/!macro customInstallMode\b/);
    expect(nsh, "only on an update").toMatch(/\$\{if\} \$\{isUpdated\}/);
    const template = readFileSync(
      join(repoRoot, "node_modules/app-builder-lib/templates/nsis/multiUserUi.nsh"),
      "utf8",
    );
    for (const name of ["customInstallMode", "isForceCurrentInstall", "isForceMachineInstall"]) {
      expect(template.toLowerCase(), name).toContain(name.toLowerCase());
    }
  });

  it("the installer's own artwork is real 24-bit BMPs at the sizes NSIS draws them", () => {
    // NSIS reads only BMP; a PNG renamed .bmp, or a wrong size, shows as the
    // stock panel or a stretched smear — and only when someone runs the
    // installer. Sizes are NSIS's: 164x314 panel, 150x57 header.
    for (const [file, w, h] of [
      ["installerSidebar.bmp", 164, 314],
      ["installerHeader.bmp", 150, 57],
    ] as const) {
      const bmp = readFileSync(join(repoRoot, "build", file));
      expect(bmp.subarray(0, 2).toString("ascii"), file).toBe("BM");
      expect(bmp.readInt32LE(18), `${file} width`).toBe(w);
      expect(bmp.readInt32LE(22), `${file} height`).toBe(h);
      expect(bmp.readUInt16LE(28), `${file} bits per pixel`).toBe(24);
      expect(bmp.length, `${file} size`).toBe(54 + Math.ceil((w * 3) / 4) * 4 * h);
    }
    expect(mainConfig.nsis?.installerSidebar).toBe("build/installerSidebar.bmp");
    expect(mainConfig.nsis?.installerHeader).toBe("build/installerHeader.bmp");
  });

  it("the Store package carries RapidCAM's identity, name and tiles — never the placeholders", () => {
    // Partner Center refuses an upload whose identity differs from Product
    // identity by one character, and a displayName that is not a reserved name
    // EXACTLY ("Rapidcam" had to be swapped for "RapidCAM"). Missing tiles are
    // not an error at all: electron-builder packs its "SampleAppx" art and the
    // Store shows that as the icon.
    expect(STORE_IDENTITY.identityName).toBe("JennB.Rapidcam");
    expect(STORE_IDENTITY.publisher).toMatch(
      /^CN=[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/,
    );
    expect(storeConfig.appx?.displayName).toBe("RapidCAM");
    expect(storeConfig.appx?.identityName).toBe(STORE_IDENTITY.identityName);
    expect(storeConfig.fileAssociations).toEqual(mainConfig.fileAssociations);
    for (const [file, w, h] of [
      ["StoreLogo.png", 50, 50],
      ["Square44x44Logo.png", 44, 44],
      ["Square150x150Logo.png", 150, 150],
      ["Wide310x150Logo.png", 310, 150],
    ] as const) {
      const png = readFileSync(join(repoRoot, "build/appx", file));
      expect(png.readUInt32BE(16), `${file} width`).toBe(w);
      expect(png.readUInt32BE(20), `${file} height`).toBe(h);
    }
  });

  it("releases are built as DRAFTS, and only a PUBLISHED one is mirrored to the public repo", () => {
    // The private repo's release files cannot be downloaded by the public, so
    // rcamhub.com/download reads jennib/rapidcam-releases. The human check is
    // pressing Publish on the draft: if release.yml stopped drafting, or the
    // mirror ran on anything but a publish, untested builds would go public.
    const release = readFileSync(join(repoRoot, ".github/workflows/release.yml"), "utf8");
    expect(release).toMatch(/gh release create "\$GITHUB_REF_NAME" --draft/);
    const mirror = readFileSync(join(repoRoot, ".github/workflows/mirror-release.yml"), "utf8");
    const on = mirror.slice(mirror.indexOf("\non:"), mirror.indexOf("\npermissions:"));
    expect(on).toMatch(/release:\s+types: \[published\]/);
    expect(on).not.toMatch(/push|pull_request|schedule|created|prereleased/);
    expect(mirror).toContain("PUBLIC_REPO: jennib/rapidcam-releases");
  });

  it("the release builds ONE Store bundle for x64 + arm64 — kept on the private draft, never mirrored", () => {
    // makeappx refuses to bundle manifests whose Dependencies differ, and
    // electron-builder's defaults differ by architecture (x64 10.0.14316,
    // arm64 10.0.16299). Measured: bundling the 2.0.0 packages failed on
    // exactly that. One explicit floor makes them match.
    expect(STORE_MIN_WINDOWS).toMatch(/^10\.0\.\d+\.0$/);
    expect(Number(STORE_MIN_WINDOWS.split(".")[2])).toBeGreaterThanOrEqual(16299); // Arm Windows' first build
    expect(storeConfig.appx?.minVersion).toBe(STORE_MIN_WINDOWS);
    expect(storeConfig.appx?.maxVersionTested).toBe(STORE_MIN_WINDOWS);
    const release = readFileSync(join(repoRoot, ".github/workflows/release.yml"), "utf8");
    expect(release).toContain("electron-builder --config electron-builder.store.config.mjs --win");
    expect(release).toMatch(/makeappx\.exe/);
    expect(release).toMatch(/files\+=\(release\/\*\.appxbundle\)/);
    // Unsigned, it cannot be installed from a download link — the mirror to
    // the PUBLIC releases repo must drop it before uploading anything.
    const mirror = readFileSync(join(repoRoot, ".github/workflows/mirror-release.yml"), "utf8");
    const drop = mirror.indexOf("rm -f out/*.appxbundle");
    expect(drop).toBeGreaterThan(-1);
    expect(drop).toBeLessThan(mirror.indexOf('gh release upload "$TAG" out/*'));
    expect(drop).toBeLessThan(mirror.indexOf('gh release create "$TAG" out/*'));
  });

  it("build/icon.png is a real 1024x1024 PNG (every platform's icon is derived from it)", () => {
    const png = readFileSync(join(repoRoot, "build/icon.png"));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.readUInt32BE(16)).toBe(1024);
    expect(png.readUInt32BE(20)).toBe(1024);
  });
});

it("the Store package declares every language the app is translated into", () => {
  // Found while adding French and Chinese to the Store listing: the manifest said en-US only, so the
  // Store showed the app as English-only although it is fully translated. Keyed by the app's own
  // locale ids, so a locale added to the app that is not mapped here fails to compile.
  // The app says zh-CN; Partner Center calls Simplified Chinese (China) zh-Hans-CN and treats zh-CN as another language.
  const BCP47: Record<SupportedLocale, string> = {
    en: "en-US",
    es: "es-ES",
    fr: "fr-FR",
    de: "de-DE",
    "zh-CN": "zh-Hans-CN",
    ja: "ja-JP",
  };
  const wanted = SUPPORTED_LOCALES.map((l) => BCP47[l.id]).sort();
  expect([...(storeConfig.appx?.languages ?? [])].sort()).toEqual(wanted);
});

function fakeBridge(initial = "") {
  const files = new Map<string, string>([["/work/part.rcam", initial]]);
  const writes: [string, string][] = [];
  let listener: ((f: { path: string; name: string; text: string }) => void) | null = null;
  const bridge: DesktopBridge = {
    platform: "test",
    onOpenFile: (cb) => {
      listener = cb;
    },
    readFile: async (p) => files.get(p) ?? "",
    writeFile: async (p, t) => {
      writes.push([p, t]);
      files.set(p, t);
    },
  };
  return {
    bridge,
    writes,
    deliver: (f: { path: string; name: string; text: string }) => listener?.(f),
  };
}

describe("desktop bridge: a file the OS opened", () => {
  afterEach(() => {
    delete window.rcamDesktop;
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });

  it("the handle writes nothing until close, then the whole text once", async () => {
    const { bridge, writes } = fakeBridge();
    const w = await pathFileHandle(bridge, "/work/part.rcam", "part.rcam").createWritable();
    await w.write("{");
    await w.write("}");
    expect(writes).toEqual([]);
    await w.close();
    expect(writes).toEqual([["/work/part.rcam", "{}"]]);
  });

  it("an aborted write leaves the file alone", async () => {
    const { bridge, writes } = fakeBridge();
    const w = await pathFileHandle(bridge, "/work/part.rcam", "part.rcam").createWritable();
    await w.write("half a file");
    await w.abort();
    expect(writes).toEqual([]);
  });

  it("in a browser (no bridge) nothing is installed", () => {
    const open = vi.fn();
    installDesktopFileOpen(open);
    expect(open).not.toHaveBeenCalled();
  });

  it("double-click then Save overwrites THAT file — no picker, no download", async () => {
    const text = readFileSync(join(repoRoot, "examples/bolt-circle.rcam"), "utf8");
    const { bridge, writes, deliver } = fakeBridge(text);
    window.rcamDesktop = bridge;
    // Electron is Chromium, so the picker exists; Save must not reach for it.
    const picker = vi.fn();
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = picker;

    const doc = new CADDocument({ width: 200, height: 160 }, "mm");
    const pm = new ProjectManager(doc, {
      onDocumentChange: () => {},
      onDirtyChanged: () => {},
      onSolve: () => {},
      onFitView: () => {},
      onCloseEditors: () => {},
      onDiagnostics: () => {},
    });
    const opened = new Promise<void>((resolve) =>
      installDesktopFileOpen(async (t, n, h) => {
        await pm.openFileText(t, n, h);
        resolve();
      }),
    );
    deliver({ path: "/work/part.rcam", name: "part.rcam", text });
    await opened;

    expect(pm.currentFileName).toBe("part");
    // Control: the document really loaded, so the save below writes a real design.
    expect(doc.entities.length).toBeGreaterThan(1);

    await pm.fileSave();
    expect(picker).not.toHaveBeenCalled();
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("/work/part.rcam");
    const saved = JSON.parse(writes[0][1]);
    expect(saved.entities.length).toBe(JSON.parse(text).entities.length);
    expect(pm.isDirty).toBe(false);
  });
});
