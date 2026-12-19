/**
 * Installed plugins' tool library importers (plugin API 3), as the Tool Library
 * sees them: the extensions each reads, and a way to read one file.
 *
 * The manager registers an entry per importer when a plugin is installed or
 * loaded at start-up. Reading goes through {@link readToolFile}, which is the
 * one road from a picked file to the import preview: the size limit before the
 * sandbox starts, the plugin's `read` in its worker, and the record check
 * (cam/toolImportCheck.ts) after it. The plugin never sees the library.
 */

import { checkImportedTools, TOOL_IMPORT_LIMITS, type ToolImportCheck, ToolImportError } from "../cam/toolImportCheck";
import type { ToolsRunResult } from "./protocol";

export interface PluginToolImporter {
  /** `plugin:<plugin>/<importer>`. */
  id: string;
  pluginId: string;
  pluginName: string;
  importerId: string;
  name: string;
  description: string;
  extensions: string[];
  /** Run the plugin's `read` in its sandbox. Never rejects. */
  read: (bytes: Uint8Array, file: { name: string; size: number }) => Promise<ToolsRunResult>;
}

const registry = new Map<string, PluginToolImporter>();
const listeners = new Set<() => void>();

export function registerPluginToolImporter(r: PluginToolImporter): void {
  registry.set(r.id, r);
  for (const cb of listeners) cb();
}

export function unregisterPluginToolImporter(id: string): void {
  if (registry.delete(id)) for (const cb of listeners) cb();
}

/** Installed importers, in install order. */
export function pluginToolImporters(): PluginToolImporter[] {
  return [...registry.values()];
}

export function onToolImportersChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The extension of `filename`, lower case, without the dot ("" when it has none). */
export function extensionOf(filename: string): string {
  const m = /\.([^./\\]+)$/.exec(filename);
  return m ? m[1].toLowerCase() : "";
}

/** The installed importers that read files named like `filename`. */
export function importersFor(filename: string): PluginToolImporter[] {
  const ext = extensionOf(filename);
  return ext ? pluginToolImporters().filter((r) => r.extensions.includes(ext)) : [];
}

/**
 * Read one file with a plugin importer and check what it returns. Rejects with
 * {@link ToolImportError} and a message for the user; the plugin's own message
 * is quoted with its name.
 */
export async function readToolFile(
  importer: PluginToolImporter,
  file: { name: string; bytes: Uint8Array },
): Promise<ToolImportCheck> {
  const size = file.bytes.byteLength;
  if (size > TOOL_IMPORT_LIMITS.bytes) {
    throw new ToolImportError(`the file is larger than ${TOOL_IMPORT_LIMITS.bytes / 1_000_000} MB`);
  }
  // A copy: whatever the plugin does to its bytes, the caller's stay as they were.
  const r = await importer.read(file.bytes.slice(), { name: file.name, size });
  if (!r.ok) throw new ToolImportError(`${importer.pluginName}: ${String(r.message).slice(0, 300)}`);
  return checkImportedTools(r.tools);
}
