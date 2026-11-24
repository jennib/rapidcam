import { PostProcessor } from "./base";

/**
 * Smoothieware (v1, CNC build) — Smoothieboard and its clones.
 *
 * The motion words are GRBL's (G0–G3 with I/J, G17, G21, G90, G53–G59), so the
 * toolpath body is the GRBL one and beziers are flattened (no `G5`). Four things
 * are not, all read from the firmware source (GcodeDispatch.cpp, Robot.cpp,
 * Player.cpp, SpindleControl.cpp on the `edge` branch):
 *
 *  - **`M0` does nothing.** Its handler is commented out, and an unknown code is
 *    answered `ok` without an error, so an `M0` at a tool change would let the
 *    machine carry straight on with the old cutter. The pause is `M600`
 *    (suspend): the queue drains, the position is saved, and the console
 *    command `resume` (or `M601`) returns to it and continues.
 *  - **There is no `M6`.** `T<n>` only sets a number for later commands. So every
 *    tool change is posted as a manual one, even with "Automatic tool changer"
 *    ticked — a `T2 M6` would be acknowledged and cut with T1.
 *  - **`M30` is "delete file from SD"** unless `grbl_mode` is on. The program ends
 *    with `M2`, which is end-of-program in both modes.
 *  - **A bare `S` word is not a spindle command** — only `M3 S…` reaches the
 *    spindle module — so a speed change is written as `M3 S…`.
 */
export class Smoothieware extends PostProcessor {
  readonly name = "smoothie";
  override readonly honoursToolChanger = false;

  override headerNotes(): string[] {
    return [
      "; Smoothieware: tool changes pause with M600 - type resume (or send M601) to continue",
      "; Smoothieware: coolant M7/M8/M9 needs a switch module set up in config",
    ];
  }

  override manualPause(): string {
    return "M600 ; pause for manual tool change - resume to continue";
  }

  override manualPauseCommented(): string {
    return "; M600 ; uncomment to pause for manual tool change";
  }

  override spindleSpeedChange(rpm: number): string {
    return `M3 S${rpm} ; spindle speed change`;
  }

  override programEnd(): string {
    return "M2 ; end program";
  }
}
