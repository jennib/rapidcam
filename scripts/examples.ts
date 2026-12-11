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
import { example as boxJointTabSlot } from "./build-box-joint-tab-slot";
import { example as bracket } from "./build-bracket";
import { example as blockHolePattern } from "./build-block-hole-pattern";
import { example as clampedToolplate } from "./build-clamped-toolplate";
import { example as flipSpacerBlock } from "./build-flip-spacer-block";
import { example as nestedSheet } from "./build-nested-sheet";
import { example as laserCoaster } from "./build-laser-coaster";
import { example as enclosureLid } from "./build-enclosure-lid";
import { example as fingerJointDrawer } from "./build-finger-joint-drawer";
import { example as foldTray } from "./build-fold-tray";
import { example as inlayCoaster } from "./build-inlay-coaster";
import { example as keychainTag } from "./build-keychain-tag";
import {
  camExample as mountingPlateCam,
  sketchExample as mountingPlate,
} from "./build-mounting-plate";
import { example as parametricBox } from "./build-parametric-box";
import { example as rcamLogo } from "./build-rcam-logo";
import { example as reliefMedallion } from "./build-relief-medallion";
import {
  laserExample as roundBarCenterFinderLaser,
  millExample as roundBarCenterFinder,
} from "./build-round-bar-center-finder";
import { example as rotarySpiralDowel } from "./build-rotary-spiral-dowel";
import { example as surfacedSignBlank } from "./build-surfaced-sign-blank";
import { example as tufted } from "./build-tufted-door-mat";
import { example as tumblerWrap } from "./build-tumbler-wrap";
import { example as vcarveSign } from "./build-vcarve-sign";

export const EXAMPLES: Example[] = [
  boltCircle,
  boxJointTabSlot,
  blockHolePattern,
  bracket,
  clampedToolplate,
  flipSpacerBlock,
  enclosureLid,
  fingerJointDrawer,
  foldTray,
  inlayCoaster,
  laserCoaster,
  keychainTag,
  mountingPlate,
  mountingPlateCam,
  nestedSheet,
  parametricBox,
  rcamLogo,
  reliefMedallion,
  roundBarCenterFinder,
  roundBarCenterFinderLaser,
  rotarySpiralDowel,
  surfacedSignBlank,
  tufted,
  tumblerWrap,
  vcarveSign,
];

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
export const NOT_YET_BUILT: string[] = [];
