/** Monotonic id generation, namespaced by prefix (e.g. "ent", "con", "dim"). */

const counters: Record<string, number> = {};

export function nextId(prefix: string): string {
  counters[prefix] = (counters[prefix] ?? 0) + 1;
  return `${prefix}${counters[prefix]}`;
}

/**
 * What a COUNTER id looks like: a prefix followed by a number ("ent12", "blk3").
 *
 * Exported because it is a fact about ids, and a second copy of it elsewhere can
 * disagree with this one — a test asserting "not counter-shaped" against a
 * lookalike pattern silently stops testing the real thing. `updateCounter`
 * defines it; everyone else asks.
 *
 * Counter ids are unique only WITHIN one document. An id that leaves the
 * document — into the block library, into a file someone else opens — must be
 * globally unique instead (timestamp+random). See plan §14.8.
 */
export const COUNTER_ID_RE = /^([a-zA-Z]+)(\d+)$/;

export function updateCounter(id: string): void {
  const match = id.match(COUNTER_ID_RE);
  if (match) {
    const prefix = match[1];
    const num = parseInt(match[2], 10);
    if (!counters[prefix] || counters[prefix] < num) {
      counters[prefix] = num;
    }
  }
}
