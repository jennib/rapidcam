import { describe, expect, it, beforeEach, vi } from "vitest";
import {
  parseGrblStatus,
  formatJogCommand,
  formatZeroCommand,
  isWebSerialSupported,
} from "../src/io/webserial";
import {
  getSerialBaudRate,
  setSerialBaudRate,
  getSerialProbeThickness,
  setSerialProbeThickness,
  getSerialProbeFeed,
  setSerialProbeFeed,
  getSerialProbeMaxDistance,
  setSerialProbeMaxDistance,
  getSenderApp,
  setSenderApp,
  DEFAULT_SERIAL_BAUD,
  DEFAULT_PROBE_THICKNESS,
} from "../src/core/prefs";

function fakeLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as unknown as Storage;
}

describe("WebSerial GRBL Parser", () => {
  it("parses an idle status line correctly", () => {
    const raw = "<Idle|MPos:0.000,0.000,0.000|WPos:0.000,0.000,0.000|FS:0,0>";
    const status = parseGrblStatus(raw);
    expect(status).not.toBeNull();
    expect(status!.state).toBe("Idle");
    expect(status!.wpos).toEqual({ x: 0, y: 0, z: 0 });
    expect(status!.mpos).toEqual({ x: 0, y: 0, z: 0 });
    expect(status!.feedRate).toBe(0);
    expect(status!.spindleSpeed).toBe(0);
  });

  it("parses a running status line with feed, speed, and buffer info", () => {
    const raw = "<Run|MPos:12.340,56.780,-1.500|WPos:2.340,6.780,-1.500|FS:1200,18000|Bf:15,128>";
    const status = parseGrblStatus(raw);
    expect(status).not.toBeNull();
    expect(status!.state).toBe("Run");
    expect(status!.wpos).toEqual({ x: 2.34, y: 6.78, z: -1.5 });
    expect(status!.mpos).toEqual({ x: 12.34, y: 56.78, z: -1.5 });
    expect(status!.feedRate).toBe(1200);
    expect(status!.spindleSpeed).toBe(18000);
    expect(status!.buffer).toEqual({ plan: 15, rx: 128 });
  });

  it("parses pin states such as probe contact", () => {
    const raw = "<Alarm|MPos:0.000,0.000,5.000|WPos:0.000,0.000,5.000|Pn:P>";
    const status = parseGrblStatus(raw);
    expect(status).not.toBeNull();
    expect(status!.state).toBe("Alarm");
    expect(status!.pins).toBe("P");
  });

  it("calculates WPos from MPos and WCO when WPos is not explicitly sent", () => {
    const raw = "<Idle|MPos:100.000,50.000,10.000|WCO:20.000,10.000,5.000>";
    const status = parseGrblStatus(raw);
    expect(status).not.toBeNull();
    expect(status!.mpos).toEqual({ x: 100, y: 50, z: 10 });
    expect(status!.wpos).toEqual({ x: 80, y: 40, z: 5 });
  });

  it("handles 4th axis rotary coordinates", () => {
    const raw = "<Idle|MPos:10.000,20.000,-5.000,180.000|WPos:10.000,20.000,-5.000,180.000>";
    const status = parseGrblStatus(raw);
    expect(status).not.toBeNull();
    expect(status!.wpos).toEqual({ x: 10, y: 20, z: -5, a: 180 });
  });

  it("returns null for non-status lines", () => {
    expect(parseGrblStatus("ok")).toBeNull();
    expect(parseGrblStatus("Grbl 1.1h ['$' for help]")).toBeNull();
    expect(parseGrblStatus("error:20")).toBeNull();
    expect(parseGrblStatus("")).toBeNull();
  });
});

describe("WebSerial Command Formatters", () => {
  it("formats standard GRBL jog commands", () => {
    expect(formatJogCommand("X", 10, 1000)).toBe("$J=G91 G21 X+10.0000 F1000");
    expect(formatJogCommand("Y", -25.5, 1500)).toBe("$J=G91 G21 Y-25.5000 F1500");
    expect(formatJogCommand("Z", 1.25, 300)).toBe("$J=G91 G21 Z+1.2500 F300");
    expect(formatJogCommand("A", 90, 500)).toBe("$J=G91 G21 A+90.0000 F500");
  });

  it("formats axis zero commands", () => {
    expect(formatZeroCommand()).toBe("G10 L20 P1 X0 Y0 Z0");
    expect(formatZeroCommand("X")).toBe("G10 L20 P1 X0");
    expect(formatZeroCommand("Y")).toBe("G10 L20 P1 Y0");
    expect(formatZeroCommand("Z")).toBe("G10 L20 P1 Z0");
  });
});

describe("WebSerial Preferences & Persistence", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", fakeLocalStorage());
  });

  it("persists baud rate settings", () => {
    expect(getSerialBaudRate()).toBe(DEFAULT_SERIAL_BAUD);
    setSerialBaudRate(250000);
    expect(getSerialBaudRate()).toBe(250000);
    setSerialBaudRate(DEFAULT_SERIAL_BAUD);
    expect(getSerialBaudRate()).toBe(DEFAULT_SERIAL_BAUD);
  });

  it("persists touch plate thickness and probe feedrate", () => {
    expect(getSerialProbeThickness()).toBe(DEFAULT_PROBE_THICKNESS);
    setSerialProbeThickness(19.05);
    expect(getSerialProbeThickness()).toBe(19.05);

    expect(getSerialProbeFeed()).toBe(100);
    setSerialProbeFeed(150);
    expect(getSerialProbeFeed()).toBe(150);

    expect(getSerialProbeMaxDistance()).toBe(25);
    setSerialProbeMaxDistance(35);
    expect(getSerialProbeMaxDistance()).toBe(35);
  });

  it("supports WebSerial as senderApp preference", () => {
    expect(getSenderApp()).toBe("ask");
    setSenderApp("WebSerial");
    expect(getSenderApp()).toBe("WebSerial");
    setSenderApp("gSender");
    expect(getSenderApp()).toBe("gSender");
  });

  it("detects WebSerial support cleanly", () => {
    expect(typeof isWebSerialSupported()).toBe("boolean");
  });
});

/**
 * A controller on a fake serial port. Opening the port resets an Arduino-based
 * GRBL board (DTR), and it drops every byte until its bootloader hands over —
 * so the `?` sent straight after `open()` goes nowhere.
 */
function bootingController(bootMs: number) {
  const opened = { at: 0 };
  let push: ((chunk: Uint8Array) => void) | null = null;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      push = (chunk) => c.enqueue(chunk);
    },
  });
  const writes: string[] = [];
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const text = new TextDecoder().decode(chunk);
      writes.push(text);
      if (Date.now() - opened.at < bootMs) return; // still booting: dropped
      if (text.includes("?")) {
        push?.(new TextEncoder().encode("<Idle|MPos:1.000,2.000,3.000|FS:0,0>\r\n"));
      }
    },
  });
  const port = {
    readable,
    writable,
    open: async () => {
      opened.at = Date.now();
    },
    close: async () => {},
  };
  return { port, writes };
}

describe("WebSerial connect", () => {
  it("keeps asking for status until a controller that was booting answers", async () => {
    const { WebSerialEngine } = await import("../src/io/webserial");
    vi.stubGlobal("navigator", { serial: {} });
    const engine = new WebSerialEngine();
    const { port, writes } = bootingController(400);
    try {
      await engine.connect(115200, port);
      const deadline = Date.now() + 2000;
      while (engine.getStatus().state !== "Idle" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      // Control: the fake did receive the first query and dropped it.
      expect(writes[0]).toContain("?");
      expect(engine.getStatus().state).toBe("Idle");
      expect(engine.getStatus().mpos).toEqual({ x: 1, y: 2, z: 3 });
    } finally {
      await engine.disconnect();
      vi.unstubAllGlobals();
    }
  });

  it("counts as connected as soon as the port is open, before any reply", async () => {
    const { WebSerialEngine } = await import("../src/io/webserial");
    vi.stubGlobal("navigator", { serial: {} });
    const engine = new WebSerialEngine();
    const { port } = bootingController(60_000); // never answers
    try {
      await engine.connect(115200, port);
      expect(engine.isConnected()).toBe(true);
      await engine.disconnect();
      expect(engine.isConnected()).toBe(false);
      expect(engine.getStatus().state).toBe("Disconnected");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
