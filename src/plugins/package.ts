/**
 * What a plugin arrives as: a single `.js` file, or a `.zip` package.
 *
 * A package holds the plugin file and, optionally, a README:
 *
 * ```
 * acme.star-plate.zip
 *   plugin.js        the file that calls definePlugin({...})
 *   README.md        optional, shown in the Plugins dialog as plain text
 * ```
 *
 * The files may also sit inside one folder (what zipping a folder makes). The
 * plugin file is `plugin.js`, or else the archive's only `.js` file. Nothing in
 * a package is trusted more than a lone file: the plugin file goes through the
 * same sandboxed check ({@link PluginManager.inspect}), and the README is shown
 * as text, never as HTML.
 */

import { UnzipError, unzipText } from "../io/unzip";
import { MAX_PLUGIN_BYTES, PluginInstallError } from "./manager";

/** README text kept with a plugin; a longer one is cut here. */
export const MAX_README_CHARS = 20_000;

export interface PluginPackage {
  /** The plugin file's text. */
  source: string;
  readme?: string;
}

const isZip = (bytes: Uint8Array): boolean =>
  bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** Read a picked or downloaded file. Rejects with {@link PluginInstallError}. */
export async function readPluginPackage(bytes: Uint8Array): Promise<PluginPackage> {
  if (!isZip(bytes)) {
    if (bytes.length > MAX_PLUGIN_BYTES) {
      throw new PluginInstallError(`the file is larger than ${MAX_PLUGIN_BYTES / 1_000_000} MB`);
    }
    return { source: new TextDecoder("utf-8").decode(bytes) };
  }
  let files: Map<string, string>;
  try {
    // Room for the plugin file at its limit plus a README.
    files = await unzipText(bytes, MAX_PLUGIN_BYTES + 200_000);
  } catch (e) {
    throw new PluginInstallError(e instanceof UnzipError ? `the ZIP cannot be read: ${e.message}` : (e as Error).message);
  }
  // macOS adds __MACOSX/ copies of every file; they are not part of the package.
  const names = [...files.keys()].filter((n) => !n.startsWith("__MACOSX/") && !n.split("/").pop()?.startsWith("._"));
  const depth = (n: string): number => n.split("/").length - 1;
  // One folder at most: `plugin.js` or `acme.star-plate/plugin.js`.
  const shallow = names.filter((n) => depth(n) <= 1);
  const base = (n: string): string => n.split("/").pop() ?? n;
  const named = shallow.filter((n) => base(n) === "plugin.js");
  const scripts = shallow.filter((n) => base(n).endsWith(".js"));
  let entry: string;
  if (named.length === 1) entry = named[0];
  else if (named.length === 0 && scripts.length === 1) entry = scripts[0];
  else if (named.length === 0 && scripts.length === 0) {
    throw new PluginInstallError("the ZIP holds no plugin.js");
  } else {
    throw new PluginInstallError("the ZIP holds more than one plugin file; name the one to install plugin.js");
  }
  const folder = entry.includes("/") ? entry.slice(0, entry.lastIndexOf("/") + 1) : "";
  const readmeName = names.find((n) => n.startsWith(folder) && depth(n) === depth(entry) && /^readme(\.md|\.txt)?$/i.test(base(n)));
  const pkg: PluginPackage = { source: files.get(entry) ?? "" };
  const readme = readmeName ? files.get(readmeName)?.trim() : undefined;
  if (readme) pkg.readme = readme.slice(0, MAX_README_CHARS);
  return pkg;
}
