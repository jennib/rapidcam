import { afterEach } from "vitest";
import { CamBar } from "../../src/ui/camBar";

/**
 * Build a CamBar that the test suite will dispose for you.
 *
 * A CamBar schedules its run-time estimates on a 150ms debounce:
 *
 *     this.opEstTimer = window.setTimeout(() => void this.runOpEstimates(), 150);
 *
 * Most tests finish in far less than 150ms, so a bar built with `new CamBar(...)`
 * and left alone fires that timer AFTER its test has ended. `runOpEstimates`
 * then reaches for a Worker, which happy-dom does not provide, and its catch
 * logs — correctly, since in production a failed estimate should say so rather
 * than leave a card silently blank.
 *
 * The log is the problem, not the failure. Vitest forwards console output to the
 * main process over RPC, and a log emitted while the worker is being torn down
 * races that teardown:
 *
 *     EnvironmentTeardownError: Closing rpc while "onUserConsoleLog" was pending
 *
 * Every test passes and the run still exits 1. It failed CI three times in
 * twelve runs before this, landing in a DIFFERENT test file each time — whichever
 * worker happened to be closing — which is what made it look like flakiness
 * rather than a specific abandoned timer.
 *
 * `CamBar.dispose()` already clears the timer and has since it was written; its
 * own comment points at CamBackplotManager.dispose for why. Nothing was calling
 * it. So this is not a workaround for a product defect — it is the test suite
 * finally holding up its end of a contract the production code has always kept.
 *
 * Disposing globally (sweeping stray timers in a setup file) was the other
 * option and was rejected: ten test files drive `vi.useFakeTimers()` and
 * twenty-seven source files use setTimeout, so replacing the global would have
 * traded one timing puzzle for a subtler one.
 */

const live: CamBar[] = [];

export function mountCamBar(...args: ConstructorParameters<typeof CamBar>): CamBar {
  const bar = new CamBar(...args);
  live.push(bar);
  return bar;
}

afterEach(() => {
  // Reverse order, and tolerant: a test that disposes its own bar should not
  // make the sweep throw on the second call.
  while (live.length > 0) {
    try {
      live.pop()?.dispose();
    } catch {
      /* already disposed, or never fully built — nothing left to stop */
    }
  }
});
