/**
 * electron-builder config for the MICROSOFT STORE build: an MSIX (AppX) package
 * per architecture, uploaded by hand in Partner Center.
 *
 * Why the Store: Microsoft signs what it distributes, so a Store install shows
 * no "unknown publisher" warning and needs no certificate of our own — the
 * website download stays unsigned until one is bought. The Store also hands
 * each PC the right architecture, so there is no x64-or-Arm choice there.
 *
 * The three identity values come from Partner Center → RapidCAM → Product
 * management → Product identity, and must match it EXACTLY or the upload is
 * refused. They are public (they appear in every installed package's
 * manifest), so they live here rather than in a secret.
 *
 * Tile images come from `build/appx/` (rendered by `npm run desktop:icon`).
 * Without them electron-builder packs its own "SampleAppx" placeholders and
 * the Store shows those as RapidCAM's icon.
 */
import { base } from "./electron-builder.config.mjs";

/** From Partner Center → Product identity. null until copied across. */
export const STORE_IDENTITY = {
  identityName: "JennB.Rapidcam", // Package/Identity/Name
  publisher: "CN=6F0351A1-3F1F-4EE1-A5CA-B093E42D4EBB", // Package/Identity/Publisher
  publisherDisplayName: "Jenn B", // Package/Properties/PublisherDisplayName
};

/**
 * The listing: https://apps.microsoft.com/detail/9PN773VNMLLD. The reserved
 * display name is "RapidCAM" (a first reservation as "Rapidcam" had to be
 * swapped out — Partner Center treats case-only differences as one name, and
 * the package's displayName must match a reservation exactly). Reserved
 * 2026-09-25, and the first submission (2.0.0) sent the same day.
 */
export const STORE_ID = "9PN773VNMLLD";

/** TargetDeviceFamily MinVersion for EVERY architecture — see `appx` below. */
export const STORE_MIN_WINDOWS = "10.0.16299.0";

const missing = Object.entries(STORE_IDENTITY)
  .filter(([, v]) => !v)
  .map(([k]) => k);
if (missing.length && process.env.RAPIDCAM_STORE_CONFIG_CHECK !== "skip") {
  throw new Error(
    `Store build: ${missing.join(", ")} not set. Copy them from Partner Center → ` +
      "RapidCAM → Product management → Product identity into electron-builder.store.config.mjs.",
  );
}

/** @type {import("electron-builder").Configuration} */
export default {
  ...base,
  // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder expands ${…} macros itself; a JS template would expand them first, to nothing.
  artifactName: "RapidCAM-${version}-store-${arch}.${ext}",
  win: {
    target: [{ target: "appx", arch: ["x64", "arm64"] }],
  },
  appx: {
    ...STORE_IDENTITY,
    applicationId: "RapidCAM",
    displayName: "RapidCAM",
    // The icon's own green, so the tile reads as one shape rather than a mark
    // floating on Windows' default grey.
    backgroundColor: "#0F6E56",
    // Every language the app is translated into (src/i18n/types.ts SUPPORTED_LOCALES; a test keeps
    // the two in step). This was ["en-US"], so the Store showed the app as English-only. Partner
    // Partner Center wants a Store listing for each language declared here: ops/STORE_LISTING.de.txt,
    // .es.txt, .fr.txt and .zh-CN.txt hold them.
    // zh-Hans-CN, not the legacy zh-CN: Partner Center read zh-CN as "Chinese (China)", a language
    // of its own that wanted a second listing, beside the "Chinese (Simplified) (China)" one.
    languages: ["en-US", "de-DE", "es-ES", "fr-FR", "ja-JP", "zh-Hans-CN"],
    showNameOnTiles: false,
    // ONE floor for both architectures, so release.yml can bundle them. Left
    // to its defaults electron-builder writes 10.0.14316.0 into the x64
    // manifest and 10.0.16299.0 into arm64's (Arm Windows begins at 1709),
    // and makeappx refuses to bundle manifests whose Dependencies differ.
    // 16299 is the arm64 floor; x64 moves from 1607 to 1709, both long EOL.
    minVersion: STORE_MIN_WINDOWS,
    maxVersionTested: STORE_MIN_WINDOWS,
  },
};
