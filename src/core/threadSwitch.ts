/**
 * Whether the app offers cutting threads.
 *
 * Off for everybody until a test plate has been cut in wood and in aluminium and real
 * screws tried in it: a thread that is slightly out looks perfect on screen. Off means
 * the toolpath, the thread mill and Threaded Hole are not offered. A file that already
 * has a thread still opens, shows it and posts it, with pre-flight's warning.
 *
 * To try it: open the app once with `?threads=on` after the address, and `?threads=off`
 * to put it back.
 */

import { StorageKeys } from "./storageKeys";

/** Read `?threads=on` or `off` from the address, once, at start-up. */
export function readThreadSwitch(search: string): void {
  const v = new URLSearchParams(search).get("threads");
  try {
    if (v === "on") localStorage.setItem(StorageKeys.threads, "1");
    else if (v === "off") localStorage.removeItem(StorageKeys.threads);
  } catch {
    // Storage blocked: stays off.
  }
}

/** Offered in this job: switched on, or the job came with a thread, which must stay editable. */
export function threadsOffered(doc: { operations: readonly { type: string }[] }): boolean {
  return threadsOn() || doc.operations.some((o) => o.type === "thread");
}

export function threadsOn(): boolean {
  try {
    return localStorage.getItem(StorageKeys.threads) === "1";
  } catch {
    return false;
  }
}
