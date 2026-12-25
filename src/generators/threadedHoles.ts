/**
 * Threaded Hole: a hole a screw turns into, on a part that is already drawn, with the
 * toolpath that makes the hole and the one that cuts its thread (cam/threadOp.ts).
 *
 * Thread Test Plate: one size cut six times, each a little larger. Which one a screw
 * goes into depends on the cutter, the machine and the material, so it is found by
 * cutting, as a joint's clearance is (./fitTest.ts).
 *
 * Neither is offered while threads are switched off (core/threadSwitch.ts).
 */

import { THREAD_SIZES, type ThreadSize } from "../cam/thread";
import { threadsOn } from "../core/threadSwitch";
import { formatLength } from "../core/units";
import { decimalsFor } from "./fitTest";
import { bitFor } from "./hardware";
import { holePlaces } from "./holeLayout";
import type { Generator } from "./index";
import type { Handle, Pt, Sketch } from "./sketch";

/** Persisted: append, never renumber. */
const HOLE_ENDS = { through: 0, blind: 1 } as const;

const TEST_HOLES = 6;

/** The size to start on, as its place in THREAD_SIZES: M6 x 1, or 1/4-20 in an inch job. */
function startSize(inch: boolean): number {
  return THREAD_SIZES.findIndex((t) => t.id === (inch ? "1/4-20" : "M6")) + 1;
}

/** A size is saved as its place in THREAD_SIZES, from 1: append there, never reorder. */
function askSize(s: Sketch): ThreadSize {
  const value = s.param("threadSize", startSize(s.displayUnit === "in"), {
    choices: THREAD_SIZES.map((t, i) => ({ value: i + 1, label: t.label })),
    label: "Screw",
  });
  return THREAD_SIZES[value - 1];
}

/** How much hole a thread needs below it: the cutter's end goes lower than the thread it cuts. */
const roomBelow = (t: ThreadSize): number => 1.5 * t.pitch;

/** How deep a drill has to go for it: its point is not as wide as the hole. */
const drilledDepth = (t: ThreadSize, depth: number): number => depth + roomBelow(t) + 0.31 * t.hole;

/**
 * Let the hole be drilled, where the board has room for the drill's point below the
 * thread. A drill stops with its point at the underside, so in a thinner board the
 * cutter would run into the cone it leaves; there the hole is milled at its full width.
 */
const drillIf = (t: ThreadSize, depth: number, board: number): { drillDiameter?: number } =>
  board > 0 && drilledDepth(t, depth) > board ? {} : { drillDiameter: t.hole };

/** Two screw diameters is all the grip a screw can use; less where the board is thinner. */
function askDepth(s: Sketch, t: ThreadSize): number {
  const board = s.stock.thickness;
  const most = board > 0 ? board - roomBelow(t) : Number.POSITIVE_INFINITY;
  return s.param("threadDepth", Math.max(t.pitch, Math.min(2 * t.diameter, most)), {
    unit: "len",
    min: 0.5,
    label: "Thread depth",
    fromTable: true,
  });
}

export const threadedHole: Generator = {
  id: "threaded-hole",
  name: "Threaded Hole",
  description: "Holes a screw turns straight into, on the part you have selected, cut with a thread mill.",
  placement: "part",
  shown: threadsOn,
  build(s) {
    const size = askSize(s);
    const depth = askDepth(s, size);
    const ends = s.param("holeEnds", HOLE_ENDS.through, {
      choices: [
        { value: HOLE_ENDS.through, label: "Through the board" },
        { value: HOLE_ENDS.blind, label: "Just below the thread" },
      ],
      label: "Hole goes",
    });
    const larger = s.param("threadLarger", 0, {
      unit: "len",
      min: 0,
      max: 1,
      label: "Cut larger by",
    });
    const places = holePlaces(s, size.diameter);

    const board = s.stock.thickness;
    if (board > 0 && depth + roomBelow(size) > board + 1e-6) {
      s.note(
        "The thread goes too near the underside: the cutter's end would go into what is below. Make it less deep.",
        { key: "threadTooDeep" },
      );
    }
    const blind = drilledDepth(size, depth);
    const through = ends === HOLE_ENDS.through || (board > 0 && blind >= board);

    const holes: Handle[] = places.map((at) => {
      s.key(`hole-${at.key}`);
      return s.circle(at, size.hole / 2);
    });
    s.suggestOp({
      name: "Threaded Hole — Holes",
      kind: "profile-inside",
      targets: holes,
      depth: through ? "through" : -blind,
      ...drillIf(size, depth, board),
      ...bitFor(size.hole),
    });
    s.suggestOp({
      name: "Threaded Hole — Threads",
      kind: "thread",
      targets: holes,
      depth: -depth,
      thread: { ...size, larger },
    });
    return holes;
  },
};

export const threadTest: Generator = {
  id: "thread-test",
  name: "Thread Test Plate",
  description:
    "One screw size cut six times, each a little larger: the first hole the screw turns into is the one to use.",
  shown: threadsOn,
  build(s) {
    const inch = s.displayUnit === "in";
    const size = askSize(s);
    const depth = askDepth(s, size);
    // 0.002" in an inch project, so every amount is a round number there too.
    const step = s.param("step", inch ? 0.0508 : 0.05, {
      unit: "len",
      min: 0.005,
      max: 0.2,
      label: "Step between holes",
    });

    const rim = Math.max(1.5 * size.diameter, 10);
    const apart = Math.max(2.5 * size.diameter, 15);
    const w = 2 * rim + (TEST_HOLES - 1) * apart;
    const h = 2 * rim;
    const clip = 0.6 * rim;
    // The clipped corner marks the first hole, as the Fit Test Coupon's does.
    const outline: Pt[] = [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: clip, y: h },
      { x: 0, y: h - clip },
    ];
    s.key("plate");
    const plate = s.polyline(outline, { closed: true });
    const larger = Array.from({ length: TEST_HOLES }, (_, i) => i * step);
    const holes = larger.map((_, i) => {
      s.key(`hole-${i + 1}`);
      return s.circle({ x: rim + i * apart, y: rim }, size.hole / 2);
    });

    s.suggestOp({
      name: "Thread test holes",
      kind: "profile-inside",
      targets: holes,
      depth: "through",
      ...drillIf(size, depth, s.stock.thickness),
      ...bitFor(size.hole),
    });
    larger.forEach((by, i) => {
      s.suggestOp({
        name: `Thread test ${i + 1}`,
        kind: "thread",
        targets: [holes[i]],
        depth: -depth,
        thread: { ...size, larger: by },
      });
    });
    s.suggestOp({
      name: "Thread test plate — Profile (outside)",
      kind: "profile-outside",
      targets: [plate],
      depth: "through",
      ...bitFor(size.hole),
    });

    const unit = inch ? "in" : "mm";
    const d = decimalsFor(larger, unit);
    const list = `${larger.map((v) => formatLength(v, unit, d)).join(", ")} ${unit}`;
    s.note(`From the clipped corner, the threads are cut larger by ${list}.`, {
      key: "threadTestHoles",
      params: { list },
    });
    s.note(
      "Try the screw in each hole, starting at the clipped corner. The first one it turns into by hand, without forcing, is how much larger to cut. Put it in Cut larger by.",
      { key: "threadTestHowTo" },
    );
    return [plate, ...holes];
  },
};
