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

/**
 * The hidden `PointEntity` every document carries as its sketch datum, pinned at
 * world (0,0).
 *
 * Declared here rather than in document.ts so `model/variables.ts` can recognise
 * a datum-anchored dimension without importing document.ts, which imports it.
 * document.ts re-exports it, so the 30 call sites that read it from there are
 * unchanged and there is still one definition.
 *
 * NOT the same point as the WCS origin the axis glyph is drawn at — that one is
 * `resolveOrigin(doc)` and moves with the stock and `doc.origin`.
 */
export const ORIGIN_ENTITY_ID = "__origin__";

const counters: Record<string, number> = {};

export function nextId(prefix: string): string {
  counters[prefix] = (counters[prefix] ?? 0) + 1;
  return `${prefix}${counters[prefix]}`;
}

/**
 * What a COUNTER id looks like: a prefix followed by a number ("ent12", "blk3").
 *
 * Nothing persisted mints one any more — {@link uniqueId} does that — so this
 * exists for the guards that keep it that way: a test asserting "this id is not
 * counter-shaped" needs the codebase's OWN definition of the shape, because a
 * second copy written from memory can disagree with this one and silently stop
 * testing the real thing (`^[a-z]+\d+$` misses a capitalised prefix, and did).
 * See test/idReconciliation.test.ts and test/nestedBlocks.test.ts.
 */
export const COUNTER_ID_RE = /^([a-zA-Z]+)(\d+)$/;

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
