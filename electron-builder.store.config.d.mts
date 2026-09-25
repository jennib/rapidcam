// Types for the plain-JS config, so `test/desktopBuild.test.ts` can import it.
import type { Configuration } from "electron-builder";

export const STORE_IDENTITY: {
  identityName: string | null;
  publisher: string | null;
  publisherDisplayName: string | null;
};
export const STORE_ID: string;
export const STORE_MIN_WINDOWS: string;
declare const config: Configuration;
export default config;
