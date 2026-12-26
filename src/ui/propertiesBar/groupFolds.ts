/** Which groups of the Properties panel are folded, remembered on this computer. */

import { StorageKeys } from "../../core/storageKeys";

/** Folded until the user opens them. */
const FOLDED_AT_FIRST = new Set(["transform"]);

/** Read each time: every tab of the app writes the same entry. */
function read(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(StorageKeys.propertiesFolds) ?? "{}");
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Kept in memory too, for a browser that refuses storage. */
const session: Record<string, boolean> = {};

export function isGroupFolded(id: string): boolean {
  const saved = session[id] ?? read()[id];
  return typeof saved === "boolean" ? saved : FOLDED_AT_FIRST.has(id);
}

export function setGroupFolded(id: string, folded: boolean): void {
  session[id] = folded;
  try {
    localStorage.setItem(StorageKeys.propertiesFolds, JSON.stringify({ ...read(), [id]: folded }));
  } catch {
    // Storage is full or blocked: the fold lasts until the page closes.
  }
}
