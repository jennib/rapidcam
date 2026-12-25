/**
 * Comparing release versions. Shared: the page decides what to announce
 * (`src/io/updateCheck.ts`) and the shell refuses to install anything that is not
 * newer than itself (`updater.ts`). One copy, so the two cannot disagree.
 */

/**
 * Whether `candidate` is a newer release than `current`: numeric, part by part
 * ("2.0.10" > "2.0.9"), a leading "v" ignored. Anything not a plain dotted
 * version is never "newer" — a malformed tag must not nag.
 */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (v: string): number[] | null => {
    const m = /^v?(\d+(?:\.\d+)*)$/.exec(v.trim());
    return m ? m[1].split(".").map(Number) : null;
  };
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}
