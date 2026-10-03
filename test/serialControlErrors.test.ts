// @vitest-environment happy-dom
/**
 * What the serial dialog does when a command NOBODY IS AWAITING fails: a jog, a
 * jog cancel, pause/resume. The engine used to swallow a failed write, so these
 * could not fail; now they can (a write to a dead port, a reply that never comes),
 * and a call site that drops the promise turns every such failure into an
 * unhandled rejection the operator never sees.
 *
 * Vitest fails the whole run on an unhandled rejection, so a missing `.catch`
 * here shows up even where an assertion would not.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { t } from "../src/i18n";
import { CommandCancelledError, serialEngine } from "../src/io/webserial";

const toast = vi.fn();
const showError = vi.fn();
vi.mock("../src/ui/toast", () => ({ toast: (...a: unknown[]) => toast(...a) }));
vi.mock("../src/ui/errorNotice", () => ({ showError: (...a: unknown[]) => showError(...a) }));

const { showSerialControlDialog } = await import("../src/ui/serialControlDialog");

/** The button labelled `label` — an exact match first, then a substring. */
function button(label: string): HTMLButtonElement {
  const all = [...document.querySelectorAll("button")];
  const found =
    all.find((b) => b.textContent?.trim() === label) ??
    all.find((b) => b.textContent?.includes(label));
  if (!found) throw new Error(`no button labelled "${label}"`);
  return found;
}

/**
 * The jog pad's STOP (jog cancel). Not findable by label: the header's emergency
 * stop is also exactly "STOP", and comes first. The pad lays out X-, STOP, X+ in a row.
 */
function jogCancelButton(): HTMLButtonElement {
  const stop = button("X+").previousElementSibling;
  if (!(stop instanceof HTMLButtonElement) || stop.textContent?.trim() !== t("serial.btnJogStop")) {
    throw new Error("the jog pad's STOP button is no longer next to X+");
  }
  return stop;
}

/** Let any rejection from the click settle before asserting that nothing happened. */
const settled = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  document.body.innerHTML = "";
  toast.mockClear();
  showError.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("a jog that fails is reported to the operator", async () => {
  const failure = 'Command timed out: "$J=G91 G21 X+1.0000 F100"';
  vi.spyOn(serialEngine, "jog").mockRejectedValue(new Error(failure));
  showSerialControlDialog({});

  button("X+").click();

  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(failure));
});

test("a jog cancelled by the operator's own STOP says nothing", async () => {
  // The control is the test above: the same path, a different error.
  vi.spyOn(serialEngine, "jog").mockRejectedValue(
    new CommandCancelledError('Command cancelled (controller reset): "$J=G91 G21 Y+1.0000 F100"'),
  );
  showSerialControlDialog({});

  button("Y+").click();
  await settled();

  expect(serialEngine.jog).toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});

test("a jog cancel that cannot be sent is reported", async () => {
  vi.spyOn(serialEngine, "cancelJog").mockRejectedValue(new Error("Serial port is not open"));
  showSerialControlDialog({});

  jogCancelButton().click();

  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("Serial port is not open"));
});

test("a pause that never reaches the machine is reported, and the button keeps saying Pause", async () => {
  vi.spyOn(serialEngine, "isConnected").mockReturnValue(true);
  vi.spyOn(serialEngine, "streamProgram").mockReturnValue(new Promise(() => {})); // a job in progress
  vi.spyOn(serialEngine, "feedHold").mockRejectedValue(new Error("Serial port is not open"));
  showSerialControlDialog({ gcode: "G21\nG0 X0\n" });
  button("Start Cutting").click();
  await vi.waitFor(() => expect(serialEngine.streamProgram).toHaveBeenCalled());

  const pause = button(t("serial.btnStreamPause"));
  pause.click();

  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("Serial port is not open"));
  expect(pause.textContent).toBe(t("serial.btnStreamPause")); // not flipped to "Resume"
});
