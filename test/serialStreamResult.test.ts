// @vitest-environment happy-dom
/**
 * What the serial dialog tells you when a job ends. `streamProgram` reports a
 * controller rejection (`error:` / `ALARM:`) in its RESULT rather than by
 * throwing, and the dialog used to toast "Job completed!" for a job that
 * stopped on its first line having cut nothing.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type StreamProgress, serialEngine } from "../src/io/webserial";

const toast = vi.fn();
const showError = vi.fn();
vi.mock("../src/ui/toast", () => ({ toast: (...a: unknown[]) => toast(...a) }));
vi.mock("../src/ui/errorNotice", () => ({ showError: (...a: unknown[]) => showError(...a) }));

const { showSerialControlDialog } = await import("../src/ui/serialControlDialog");

function result(over: Partial<StreamProgress>): StreamProgress {
  return {
    currentLine: 0,
    totalLines: 2021,
    percent: 0,
    elapsedSeconds: 0,
    estimatedSeconds: 0,
    status: "completed",
    currentGcodeLine: "",
    ...over,
  };
}

async function runJob(r: StreamProgress): Promise<void> {
  vi.spyOn(serialEngine, "isConnected").mockReturnValue(true);
  vi.spyOn(serialEngine, "streamProgram").mockResolvedValue(r);
  showSerialControlDialog({ gcode: "G21\nG0 X0\n" });
  const start = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Start Cutting"),
  );
  expect(start, "Start Cutting button").toBeTruthy();
  start?.click();
  await vi.waitFor(() => expect(serialEngine.streamProgram).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  document.body.innerHTML = "";
  toast.mockClear();
  showError.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("a completed job says so (the control)", async () => {
  await runJob(result({ status: "completed", currentLine: 2021 }));
  expect(toast).toHaveBeenCalledWith("Job completed!");
  expect(showError).not.toHaveBeenCalled();
});

test("a controller rejection is an error naming the line — never 'Job completed!'", async () => {
  await runJob(
    result({ status: "error", currentLine: 0, currentGcodeLine: "G0 X0", error: "Controller error:20" }),
  );
  expect(toast).not.toHaveBeenCalledWith("Job completed!");
  expect(showError).toHaveBeenCalledTimes(1);
  const msg = String(showError.mock.calls[0][0]);
  expect(msg).toContain("line 1 of 2021");
  expect(msg).toContain("G0 X0");
  expect(msg).toContain("error:20");
});

test("an operator stop is not reported as completed", async () => {
  await runJob(result({ status: "aborted", currentLine: 12 }));
  expect(toast).toHaveBeenCalledWith("Job stopped.");
  expect(toast).not.toHaveBeenCalledWith("Job completed!");
});
