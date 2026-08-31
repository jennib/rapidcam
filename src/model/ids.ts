/**
 * Id generation. Two kinds, and which one to use is decided by where the id
 * GOES, not by what it names:
 *
 * - {@link uniqueId} — for anything persisted or shared (every id in a `.rcam`,
 *   every id in the block library). Globally unique, so two branches editing one
 *   file cannot mint the same id for different things.
 * - {@link nextId} — a per-prefix counter, unique only within one document. For
 *   ids that never leave it.
 */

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

/**
 * An id for something that LEAVES this document — into a `.rcam` someone else
 * opens, into the block library, into a branch that will later be merged.
 *
 * {@link nextId} is unique only within one document, which is exactly wrong for
 * anything persisted: two people editing one file on two branches both mint
 * `ent8` for different shapes, and merging fuses them into one — silently wrong
 * geometry, the worst failure shape this codebase has. Timestamp+random
 * survives that: the timestamp separates sessions, the six random base36 chars
 * separate ids minted inside one millisecond (36^6 ~ 2.2e9 per prefix per ms).
 *
 * The prefix is cosmetic. Every id in the format is an opaque string and
 * nothing branches on one, so it exists to make a file readable, not to carry
 * meaning — pass none where the id is already scoped by something else (a
 * polyline's vertex ids are scoped by their entity).
 */
export function uniqueId(prefix = ""): string {
  const body = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return prefix ? `${prefix}-${body}` : body;
}
