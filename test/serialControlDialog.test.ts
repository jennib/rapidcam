// @vitest-environment happy-dom
/**
 * The machine-controller dialog (src/ui/serialControlDialog.ts): what it tells the operator after
 * a job stops on an error, when it lets a job start, how it writes the console, and what it says
 * in a browser without Web Serial or with an experimental one.
 *
 * The engine is mocked at its edge (`streamProgram`, the status subscription, `getStatus`) — the
 * engine itself is covered over a fake port in test/webserialEngine.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setHasToolChanger } from "../src/core/prefs";
import { setLocaleSetting, t } from "../src/i18n";
import { type MachineStatus, type StreamProgress, serialEngine } from "../src/io/webserial";

const toast = vi.fn();
const showError = vi.fn();
vi.mock("../src/ui/toast", () => ({ toast: (...a: unknown[]) => toast(...a) }));
vi.mock("../src/ui/errorNotice", () => ({ showError: (...a: unknown[]) => showError(...a) }));

const { showSerialControlDialog } = await import("../src/ui/serialControlDialog");

const status = (state: MachineStatus["state"]): MachineStatus => ({
  state,
  wpos: { x: 0, y: 0, z: 0 },
  mpos: { x: 0, y: 0, z: 0 },
  feedRate: 0,
  spindleSpeed: 0,
  pins: "",
});

/** The button whose label is exactly `label`, else one containing it. */
function button(label: string): HTMLButtonElement {
  const all = [...document.querySelectorAll("button")];
  const found =
    all.find((b) => b.textContent?.trim() === label) ??
    all.find((b) => b.textContent?.includes(label));
  if (!found) throw new Error(`no button labelled "${label}"`);
  return found;
}

const job = (over: Partial<StreamProgress>): StreamProgress => ({
  currentLine: 2,
  totalLines: 10,
  percent: 20,
  elapsedSeconds: 1,
  estimatedSeconds: 4,
  status: "error",
  currentGcodeLine: "G1 X5",
  error: "Controller error:20",
  ...over,
});

/** Opens the dialog over a mocked, CONNECTED engine and returns a way to push status reports in. */
function openConnected(gcode: string | undefined = "G21\nG0 X0\n"): {
  report: (state: MachineStatus["state"]) => void;
} {
  let listener: (s: MachineStatus) => void = () => {};
  let current = status("Idle");
  vi.spyOn(serialEngine, "isConnected").mockReturnValue(true);
  vi.spyOn(serialEngine, "getStatus").mockImplementation(() => current);
  vi.spyOn(serialEngine, "onStatus").mockImplementation((cb) => {
    listener = cb;
    return () => {};
  });
  vi.spyOn(serialEngine, "onLog").mockReturnValue(() => {});
  showSerialControlDialog({ gcode });
  return {
    report: (state) => {
      current = status(state);
      listener(current);
    },
  };
}

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  setLocaleSetting("en");
  toast.mockClear();
  showError.mockClear();
  vi.stubGlobal("navigator", { serial: {}, userAgent: "Mozilla/5.0 Chrome/140" });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setLocaleSetting("en");
});

describe("after a job stops on an error", () => {
  const runFailedJob = async (over: Partial<StreamProgress>) => {
    const ui = openConnected();
    vi.spyOn(serialEngine, "streamProgram").mockResolvedValue(job(over));
    button(t("serial.btnStreamStart")).click();
    await vi.waitFor(() => expect(showError).toHaveBeenCalled());
    return ui;
  };

  it("says the machine was held, and what to do, when the hold went out", async () => {
    await runFailedJob({ held: true });

    const shown = String(showError.mock.calls[0][0]);
    expect(shown).toContain("Job stopped at line 3 of 10");
    expect(shown).toContain(t("serial.jobHeld"));
    expect(shown).toMatch(/press STOP/);
  });

  it("does not claim a hold that could not be sent", async () => {
    await runFailedJob({ held: false });

    const shown = String(showError.mock.calls[0][0]);
    expect(shown).toContain("Job stopped at line 3 of 10"); // the control: the error is still shown
    expect(shown).not.toContain(t("serial.jobHeld"));
  });
});

describe("when Start is available", () => {
  const start = (): HTMLButtonElement => button(t("serial.btnStreamStart"));

  it.each(["Run", "Jog", "Hold", "Door", "Home", "Tool"] as const)(
    "is off while the machine reports %s, and back on at Idle",
    (state) => {
      const { report } = openConnected();
      expect(start().disabled).toBe(false); // the control: an idle, connected machine

      report(state);
      expect(start().disabled).toBe(true);

      report("Idle");
      expect(start().disabled).toBe(false);
    },
  );

  it("stays on in an alarm, so the first line can say why it was refused", () => {
    const { report } = openConnected();

    report("Alarm");

    expect(start().disabled).toBe(false);
  });

  it("stays off for the whole job, whatever a status report says mid-job", async () => {
    const { report } = openConnected();
    let finish: (p: StreamProgress) => void = () => {};
    vi.spyOn(serialEngine, "streamProgram").mockReturnValue(
      new Promise<StreamProgress>((resolve) => {
        finish = resolve;
      }),
    );
    start().click();
    await vi.waitFor(() => expect(serialEngine.streamProgram).toHaveBeenCalled());

    report("Idle"); // between two moves the controller can say Idle
    expect(start().disabled).toBe(true);

    finish(job({ status: "completed", error: undefined }));
    await vi.waitFor(() => expect(start().disabled).toBe(false));
  });

  it("stays off after a failed job until the machine is no longer held", async () => {
    const { report } = openConnected();
    vi.spyOn(serialEngine, "streamProgram").mockResolvedValue(job({ held: true }));
    start().click();
    await vi.waitFor(() => expect(showError).toHaveBeenCalled());

    report("Hold"); // the hold the engine just sent
    expect(start().disabled).toBe(true);

    vi.spyOn(serialEngine, "emergencyStop").mockResolvedValue(undefined);
    button(t("serial.emergencyStopAbort")).click(); // the STOP the message asked for
    await vi.waitFor(() => expect(serialEngine.emergencyStop).toHaveBeenCalled());
    report("Idle");
    expect(start().disabled).toBe(false);
  });

  it("is on with no connection, so the click can still say 'connect first'", () => {
    vi.spyOn(serialEngine, "isConnected").mockReturnValue(false);
    vi.spyOn(serialEngine, "getStatus").mockReturnValue(status("Disconnected"));
    vi.spyOn(serialEngine, "onStatus").mockReturnValue(() => {});
    vi.spyOn(serialEngine, "onLog").mockReturnValue(() => {});
    showSerialControlDialog({ gcode: "G21\n" });

    expect(start().disabled).toBe(false);
  });
});

describe("the state pill", () => {
  it("shows grblHAL's Tool state like a hold, not as an unknown grey", () => {
    const { report } = openConnected();
    const pill = [...document.querySelectorAll("span")].find((s) => s.textContent === "IDLE");
    if (!pill) throw new Error("no state pill");

    report("Hold");
    const holdColor = pill.style.color;
    report("Tool");

    expect(pill.textContent).toBe("TOOL");
    expect(pill.style.color).toBe(holdColor);
    report("Run");
    expect(pill.style.color).not.toBe(holdColor); // the control: the colour does depend on the state
  });
});

describe("a tool change", () => {
  it("shows the tool and the size of the bit once the engine has said everything it says", async () => {
    setHasToolChanger(false); // on by default, and then the machine changes the bit
    openConnected("; *** Manual tool change to T2 (dia 3.175mm) ***\nM0\nM30");
    // Only the port is stubbed: the engine reports the change in two calls, and the second
    // one used to write over the size.
    const engine = serialEngine as unknown as { finishQueuedMoves(): Promise<string> };
    vi.spyOn(engine, "finishQueuedMoves").mockResolvedValue("stopped");
    vi.spyOn(serialEngine, "sendCommand").mockResolvedValue("ok");

    button(t("serial.btnStreamStart")).click();
    await vi.waitFor(() => expect(serialEngine.isPausedForToolChange()).toBe(true));
    const card = button(t("serial.tcResume")).parentElement as HTMLElement;
    expect(card.style.display).toBe("flex");
    expect(card.textContent).toContain("#2 (\u23003.175mm)");

    button(t("serial.tcResume")).click();
    await vi.waitFor(() => expect(serialEngine.isStreamActive()).toBe(false));
  });

  it("shows what the job is waiting for", async () => {
    openConnected();
    vi.spyOn(serialEngine, "streamProgram").mockImplementation(async (_gcode, opts) => {
      opts?.onProgress?.(job({ status: "streaming", error: undefined, notice: "Waiting for it" }));
      return job({ status: "completed", error: undefined });
    });
    button(t("serial.btnStreamStart")).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Waiting for it"));
  });
});

describe("the console", () => {
  it("shows what was typed and answered literally — it is text, not markup", async () => {
    openConnected();
    vi.spyOn(serialEngine, "sendCommand").mockResolvedValue("error:<b>20</b>");
    const input = document.querySelector<HTMLInputElement>(
      `input[placeholder="${t("serial.cmdPlaceholder")}"]`,
    );
    if (!input) throw new Error("no console input");

    input.value = "G1 X<5 <i>x</i>";
    button(t("serial.btnSend")).click();

    await vi.waitFor(() => expect(serialEngine.sendCommand).toHaveBeenCalled());
    const log = input.closest("details") as HTMLElement;
    await vi.waitFor(() => expect(log.textContent).toContain("error:<b>20</b>"));
    expect(log.textContent).toContain("> G1 X<5 <i>x</i> → error:<b>20</b>");
    expect(log.querySelector("b")).toBeNull();
    expect(log.querySelector("i")).toBeNull();
  });

  it("shows a failed command in red, also literally", async () => {
    openConnected();
    vi.spyOn(serialEngine, "sendCommand").mockRejectedValue(new Error('timed out: "G1 X<5"'));
    const input = document.querySelector<HTMLInputElement>(
      `input[placeholder="${t("serial.cmdPlaceholder")}"]`,
    ) as HTMLInputElement;

    input.value = "G1 X<5";
    button(t("serial.btnSend")).click();

    const log = input.closest("details") as HTMLElement;
    await vi.waitFor(() => expect(log.textContent).toContain('timed out: "G1 X<5"'));
  });
});

describe("browser support", () => {
  const notice = (): HTMLElement | undefined =>
    document.querySelector<HTMLElement>('[data-notice="browser-support"]') ?? undefined;
  const connect = (): HTMLButtonElement => button(t("serial.btnConnect"));

  const open = () => {
    vi.spyOn(serialEngine, "getStatus").mockReturnValue(status("Disconnected"));
    vi.spyOn(serialEngine, "onStatus").mockReturnValue(() => {});
    vi.spyOn(serialEngine, "onLog").mockReturnValue(() => {});
    showSerialControlDialog({});
  };

  it("a Chromium browser with Web Serial shows no notice and can connect (the control)", () => {
    open();

    expect(notice()).toBeUndefined();
    expect(connect().disabled).toBe(false);
  });

  it("a browser without Web Serial says so and cannot connect", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Safari/605" });
    open();

    expect(notice()?.textContent).toContain("Direct USB needs Web Serial");
    expect(connect().disabled).toBe(true);
  });

  it("Firefox WITH Web Serial gets the experimental advisory and can connect", () => {
    vi.stubGlobal("navigator", { serial: {}, userAgent: "Mozilla/5.0 Firefox/153.0" });
    open();

    expect(notice()?.textContent).toContain("Firefox Web Serial support is experimental");
    expect(connect().disabled).toBe(false);
  });

  it("Firefox WITHOUT Web Serial gets the unsupported message — not the advisory — and cannot connect", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Firefox/115.0" });
    open();

    const text = notice()?.textContent ?? "";
    expect(text).toContain("Direct USB needs Web Serial");
    expect(text).not.toContain("experimental");
    expect(connect().disabled).toBe(true);
  });

  it("the link is in the operator's language: French reads 'ou l'application de bureau RapidCAM.'", () => {
    setLocaleSetting("fr");
    vi.stubGlobal("navigator", { serial: {}, userAgent: "Mozilla/5.0 Firefox/153.0" });
    open();

    const text = notice()?.textContent ?? "";
    expect(text).toMatch(/ou l'application de bureau RapidCAM\.$/);
    expect(text).not.toContain("desktop app");
  });

  it("the link is in the operator's language: Spanish reads 'o la aplicación de escritorio RapidCAM.'", () => {
    setLocaleSetting("es");
    vi.stubGlobal("navigator", { serial: {}, userAgent: "Mozilla/5.0 Firefox/153.0" });
    open();

    const text = notice()?.textContent ?? "";
    expect(text).toMatch(/o la aplicación de escritorio RapidCAM\.$/);
    expect(text).not.toContain("desktop app");
  });

  it("Chinese ends with the link label and a full-width stop", () => {
    setLocaleSetting("zh-CN");
    vi.stubGlobal("navigator", { serial: {}, userAgent: "Mozilla/5.0 Firefox/153.0" });
    open();

    const text = notice()?.textContent ?? "";
    expect(text).toMatch(/RapidCAM 桌面应用。$/);
    expect(text).not.toContain("desktop app");
  });

  it.each([
    ["fr", /Chromium.*application de bureau RapidCAM.*navigateur\.$/s],
    ["es", /Chromium.*aplicación de escritorio RapidCAM.*navegador que uses\.$/s],
    ["zh-CN", /Chromium.*RapidCAM 桌面应用.*连接。$/s],
  ] as const)("the unsupported message is localized in %s too", (locale, expected) => {
    setLocaleSetting(locale);
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Safari/605" });
    open();

    const text = notice()?.textContent ?? "";
    expect(text).toMatch(expected);
    expect(text).not.toContain("Direct USB needs Web Serial"); // not the English
  });
});
