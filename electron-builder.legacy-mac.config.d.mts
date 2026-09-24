// Types for the plain-JS config, so `test/desktopBuild.test.ts` can import it.
import type { Configuration } from "electron-builder";

export const LEGACY_ELECTRON_VERSION: string;
export const LEGACY_MAC_MIN_SYSTEM_VERSION: string;
declare const config: Configuration;
export default config;
