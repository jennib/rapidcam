/**
 * Every example that has a builder, in one list.
 *
 * Two consumers, and they must see the same list or the guard is theatre:
 * `scripts/build-examples.ts` (what `npm run examples` writes) and
 * `test/examplesReproducible.test.ts` (what the gate checks). A builder added to
 * one and not the other is an example that regenerates without ever being
 * checked, or is checked against a file nothing regenerates.
 */
import type { Example } from "./exampleKit";
import { example as boltCircle } from "./build-bolt-circle";
import { example as bracket } from "./build-bracket";
import { example as laserCoaster } from "./build-laser-coaster";
import { example as enclosureLid } from "./build-enclosure-lid";
import { example as foldTray } from "./build-fold-tray";
import { example as keychainTag } from "./build-keychain-tag";
import { camExample as mountingPlateCam, sketchExample as mountingPlate } from "./build-mounting-plate";
import { example as parametricBox } from "./build-parametric-box";

export const EXAMPLES: Example[] = [boltCircle, bracket, enclosureLid, foldTray, laserCoaster, keychainTag, mountingPlate, mountingPlateCam, parametricBox];

/**
 * Examples still authored as raw `.rcam` with no builder.
 *
 * Written down rather than inferred, because a guard that only checks what is
 * registered reports a clean sweep of whatever has been converted so far — and
 * "the examples are guarded" would then be true of one file out of sixteen. The
 * reproducibility test asserts this list plus the registered ones accounts for
 * every file in `examples/`, so converting one without striking it here fails,
 * and so does adding a new example that is neither.
 */
export const NOT_YET_BUILT = [
  "box-joint-tab-slot.rcam",
  "inlay-coaster.rcam",
  "rcam-logo.rcam",
  "relief-medallion.rcam",
  "rotary-spiral-dowel.rcam",
  "surfaced-sign-blank.rcam",
  "tumbler-wrap.rcam",
  "vcarve-sign.rcam",
];
