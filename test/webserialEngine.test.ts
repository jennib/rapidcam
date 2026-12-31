/**
 * The Web Serial engine, driven end to end over a FAKE PORT.
 *
 * Every other serial test stubs a layer of the engine away: the `streamProgram`
 * tests spy on `sendCommand`, and the dialog tests mock `streamProgram`. So the
 * read loop, the reply queue, the write mutex and the timeouts — the parts that
 * decide whether a command is ever answered — ran nowhere in the suite. That is
 * how a STOP that left the stream "active" for 30 s, and then handed every
 * later command the PREVIOUS command's `ok`, shipped green.
 *
 * The reply queue is the thing to hold in your head: GRBL has no request ids, so
 * an `ok` / `error` is paired with a command purely by POSITION in a queue of
 * waiters. A waiter left behind (the controller dropped its input on a soft
 * reset, the port closed, a write never left) does not just hang — it takes the
 * reply meant for the NEXT command, and every reply after that lands one waiter
 * early. Most tests below are therefore "the NEXT command still gets its own
 * reply", not only "this one failed fast".
 *
 * The fake "controller" is the `onWrite` hook: it sees each chunk the engine
 * writes and answers with `port.push(...)`. Silence is a legitimate answer — it
 * is what a full planner (the `ok` is withheld until there is room) and a soft
 * reset (the input is discarded) both look like.
 */
import { ReadableStream, WritableStream } from "node:stream/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CommandCancelledError,
  type StreamProgress,
  WebSerialEngine,
  type WebSerialEngineOptions,
} from "../src/io/webserial";

class FakePort {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: { getWriter(): unknown } | null = null;
  /** Every chunk the engine wrote, in order (status polls included). */
  written: string[] = [];
  closed = false;
  /** Called with each chunk written — the "controller". Answer with `push`. */
  onWrite: (chunk: string) => void = () => {};
  private working: WritableStream<Uint8Array> | null = null;
  private source!: ReadableStreamDefaultController<Uint8Array>;
  private broken: Error | null = null;
  private readEnded = false;

  async open(_options?: unknown): Promise<void> {
    this.readEnded = false; // a port can be opened again after it was closed
    this.readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.source = controller;
      },
      cancel: () => {
        this.readEnded = true;
      },
    });
    this.working = new WritableStream<Uint8Array>({
      write: (chunk) => {
        const text = new TextDecoder().decode(chunk);
        this.written.push(text);
        this.onWrite(text);
      },
    });
    this.writable = this.working;
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  /** A line from the controller. Silently dropped once the host has stopped reading. */
  push(text: string): void {
    if (this.readEnded) return;
    this.source.enqueue(new TextEncoder().encode(text));
  }

  /** Everything written so far, as one string. */
  get wire(): string {
    return this.written.join("");
  }

  /** The device is gone: asking for a writer throws, as a dead port's does. */
  breakWrites(error: Error): void {
    this.broken = error;
    this.writable = {
      getWriter: () => {
        throw this.broken;
      },
    };
  }

  repairWrites(): void {
    this.broken = null;
    this.writable = this.working;
  }

  /** The stream ends cleanly: what a reader sees when the port closes under it. */
  endRead(): void {
    this.source.close();
  }

  /**
   * The cable is pulled. A fatal error ends the stream AND the port stops offering a
   * `readable` (Web Serial replaces it only after non-fatal errors), which is what lets a
   * read loop tell "device gone" from "a glitch worth re-reading".
   */
  unplug(): void {
    this.readable = null;
    this.source.error(new Error("The device has been lost."));
  }
}

type Outcome<T> =
  | { state: "resolved"; value: T }
  | { state: "rejected"; error: Error }
  | { state: "pending" };

/**
 * What `p` did within `ms` — resolved, rejected, or still pending. A hang is an
 * outcome here, not a hung test: the failure these tests exist for is a promise
 * that is still pending 30 s later, so asserting "it settled" has to be cheap.
 */
async function settle<T>(p: Promise<T>, ms = 1000): Promise<Outcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Outcome<T>>((resolve) => {
    timer = setTimeout(() => resolve({ state: "pending" }), ms);
  });
  const outcome = p.then(
    (value): Outcome<T> => ({ state: "resolved", value }),
    (error): Outcome<T> => ({ state: "rejected", error }),
  );
  try {
    return await Promise.race([outcome, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const engines: WebSerialEngine[] = [];

async function connected(
  opts: WebSerialEngineOptions = {},
): Promise<{ engine: WebSerialEngine; port: FakePort }> {
  const port = new FakePort();
  // bootWaitMs: the real engine waits a second after opening for an Arduino-class
  // board to finish rebooting from the DTR reset; a test has no board to wait for.
  const engine = new WebSerialEngine({ bootWaitMs: 0, ...opts });
  engines.push(engine);
  await engine.connect(115200, port);
  return { engine, port };
}

/**
 * What was written from the first occurrence of `marker` onward. The connect handshake
 * already sends a soft reset (`\x18?\n`), so asserting that a reset is on `port.wire` at all
 * proves nothing about STOP: look only at the bytes sent after the job started.
 */
const wireFrom = (port: FakePort, marker: string): string => {
  const at = port.wire.indexOf(marker);
  if (at < 0) throw new Error(`"${marker}" was never written`);
  return port.wire.slice(at);
};

/** A status report from the controller, e.g. `report(port, "Run")`. */
const report = (port: FakePort, state: string): void =>
  port.push(`<${state}|MPos:0.000,0.000,0.000|FS:0,0>\r\n`);

/**
 * `connected()` for tests that drive the clock. `setTimeout` is faked BEFORE connecting so the
 * status poll (a setTimeout chain) is on the fake clock too. Use `vi.advanceTimersByTimeAsync`
 * to move it; `settle()` and `sleep()` use the faked timers and would never fire.
 */
async function connectedOnFakeClock(
  opts: WebSerialEngineOptions = {},
): Promise<{ engine: WebSerialEngine; port: FakePort }> {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const port = new FakePort();
  const engine = new WebSerialEngine({ bootWaitMs: 0, ...opts });
  engines.push(engine);
  const connecting = engine.connect(115200, port);
  await vi.advanceTimersByTimeAsync(0); // the zero-length boot wait
  await connecting;
  return { engine, port };
}

/**
 * GRBL's realtime bytes — status `?`, hold `!`, resume `~`, soft reset 0x18, jog
 * cancel 0x85 — are acted on the instant they arrive and are NEVER answered with
 * an `ok`. A fake that acked them would hand a stale waiter the reply it needs
 * and turn the STOP tests below into a false green.
 */
const REALTIME_BYTES = new Set(["?", "!", "~", "\x18", "\x84", "\x85"]);

/** What is left of a written chunk once the realtime bytes (which are never answered) are removed. */
const withoutRealtime = (chunk: string): string =>
  [...chunk].filter((c) => !REALTIME_BYTES.has(c)).join("");

/** What GRBL prints when it comes back from a soft reset. Replies before it belong to the old session. */
const BANNER = "Grbl 1.1h ['$' for help]";

/**
 * A controller that acks every line EXCEPT those matching `silent`, and, like real GRBL,
 * prints its banner when a soft reset (0x18) comes in.
 */
function ackingExcept(port: FakePort, silent: RegExp): void {
  port.onWrite = (chunk) => {
    if (chunk.includes("\x18")) setTimeout(() => port.push(`\r\n${BANNER}\r\n`), 5);
    const line = withoutRealtime(chunk).trim();
    if (!line || silent.test(line)) return;
    if (line.startsWith("$X")) {
      setTimeout(() => port.push("[MSG:Caution: Unlocked]\r\nok\r\n"), 15);
    } else {
      setTimeout(() => port.push("ok\r\n"), 15);
    }
  };
}

/** Acks every line and answers each status poll with the state the test sets. */
function controller(port: FakePort): { set(state: string): void } {
  let state = "Run";
  port.onWrite = (chunk) => {
    if (chunk.includes("?")) setTimeout(() => report(port, state), 5);
    if (withoutRealtime(chunk).trim()) setTimeout(() => port.push("ok\r\n"), 5);
  };
  return { set: (s) => (state = s) };
}

beforeEach(() => {
  vi.stubGlobal("navigator", { serial: {} });
});

afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.disconnect().catch(() => {});
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("replies are matched to commands", () => {
  it("a command resolves on the controller's ok (the control)", async () => {
    const { engine, port } = await connected();
    ackingExcept(port, /^$/);

    const out = await settle(engine.sendCommand("G0 X1"));

    expect(out).toEqual({ state: "resolved", value: "ok" });
    expect(port.wire).toContain("G0 X1\n"); // the control: it really was sent
  });

  it("reads a status report glued to an ok and split across chunks", async () => {
    const { engine, port } = await connected();
    port.onWrite = (chunk) => {
      if (!chunk.startsWith("G1 X5")) return;
      port.push("<Idle|MPos:1.000,2.000,3.000|FS:0,0>o");
      setTimeout(() => port.push("k\r\n"), 20);
    };

    const out = await settle(engine.sendCommand("G1 X5"));

    expect(out).toEqual({ state: "resolved", value: "ok" });
    expect(engine.getStatus().mpos.x).toBe(1);
  });

  it("an Error: reply in any case ends a stream with that error, at once", async () => {
    // The wiring behind "case-insensitive controller errors": the unit tests of
    // isControllerError never prove a mixed-case reply reaches a waiting command.
    const { engine, port } = await connected();
    port.onWrite = (chunk) => {
      if (chunk.startsWith("G21")) port.push("Error:20\r\n");
    };

    const out = await settle(engine.streamProgram("G21\nG90\n"));

    expect(out.state).toBe("resolved");
    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.error).toBe("Controller Error:20");
    expect(port.wire).not.toContain("G90"); // it stopped on the first line
  });

  it("streams a whole program when every line is acked and the machine stops", async () => {
    const { engine, port } = await connected();
    controller(port).set("Idle");

    const out = await settle(
      engine.streamProgram("G21 ; metric\nG90\nG0 X10 (feed) Y20\n"),
      3000,
    );

    expect(out.state).toBe("resolved");
    expect((out as { value: StreamProgress }).value.status).toBe("completed");
    expect(port.wire).toContain("G21\nG90\nG0 X10  Y20\n");
  });
});

describe("STOP while a line's ok is outstanding", () => {
  // Ping-pong streaming spends nearly all its time parked on an `ok`, so this is
  // the usual state at the moment an operator hits STOP, not an edge case. Here
  // G1 X2 is the line in flight and its ok never comes: the planner was full,
  // and the soft reset then discards the input.
  async function parkedOnLine2(): Promise<{
    engine: WebSerialEngine;
    port: FakePort;
    job: Promise<StreamProgress>;
  }> {
    const { engine, port } = await connected();
    ackingExcept(port, /^G1 X2/);
    const job = engine.streamProgram("G1 X1\nG1 X2\nG1 X3\n");
    await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));
    return { engine, port, job };
  }

  it("abortStream ends the stream as aborted, at once — not after the command timeout", async () => {
    const { engine, port, job } = await parkedOnLine2();

    await engine.abortStream();
    const out = await settle(job);

    expect(out.state).toBe("resolved");
    expect((out as { value: StreamProgress }).value.status).toBe("aborted");
    expect(engine.isStreamActive()).toBe(false);
    expect(wireFrom(port, "G1 X2")).toContain("\x18"); // the soft reset really was sent
    expect(port.wire).not.toContain("G1 X3"); // and nothing more was streamed
    // The operator's stop is not an error: the soft reset IS the stop, and no separate
    // feed hold (the one a failed job gets) goes out ahead of it.
    expect(port.written).not.toContain("!");
  });

  it("emergencyStop does the same, and sends the stop bytes", async () => {
    const { engine, port, job } = await parkedOnLine2();

    await engine.emergencyStop();
    const out = await settle(job);

    expect(out.state).toBe("resolved");
    expect((out as { value: StreamProgress }).value.status).toBe("aborted");
    expect(engine.isStreamActive()).toBe(false);
    expect(port.wire).toContain("!\x85\x18");
    // ONE reset. Two in a row print two banners, and a command sent after the first could be
    // wiped by the second.
    expect(wireFrom(port, "G1 X2").split("\x18").length - 1).toBe(1);
  });

  it("the next commands each get their OWN reply — no stale waiter steals one", async () => {
    const { engine, job } = await parkedOnLine2();
    await engine.emergencyStop();

    // The usual thing to do after a STOP: unlock, then nudge the machine. The
    // controller answers both. With a waiter left behind from the stream's line,
    // the unlock's ok went to THAT waiter, the jog's ok went to the unlock, and
    // the jog — acked by the machine — timed out 30 s later.
    const unlock = settle(engine.unlock());
    const jog = settle(engine.jog("X", 1, 100));
    const [unlocked, jogged] = await Promise.all([unlock, jog]);

    expect(unlocked).toEqual({ state: "resolved", value: "ok" });
    expect(jogged).toEqual({ state: "resolved", value: "ok" });
    expect((await settle(job)).state).toBe("resolved");
  });

  it("a probe cut short by STOP sends no retract move", async () => {
    // probeZ answers a failure by sending `G91 G0 Z<retract> G90` — sensible when
    // the probe merely failed, dangerous when the operator has just hit STOP.
    // Cancelling the waiting command makes that catch block run at once.
    const { engine, port } = await connected();
    port.onWrite = () => {}; // the probe never completes: no contact, no reply
    const probe = engine.probeZ(1.5, 25, 100, 5);
    await vi.waitFor(() => expect(port.wire).toContain("G38.2"));

    await engine.emergencyStop();
    const out = await settle(probe);
    await sleep(150); // a retract, if one were coming, is queued by now

    expect(out.state).toBe("resolved");
    expect((out as { value: { ok: boolean } }).value.ok).toBe(false);
    expect(port.wire).not.toMatch(/G0 Z/);
  });
});

describe("connect", () => {
  it("waits out the boot delay before it talks to the controller", async () => {
    // Opening the port reboots an Arduino-class board; bytes sent while it boots
    // are lost. The delay is an option only so tests need not sit through it.
    const port = new FakePort();
    const engine = new WebSerialEngine({ bootWaitMs: 150 });
    engines.push(engine);

    const connecting = engine.connect(115200, port);
    await sleep(60);
    expect(port.written).toEqual([]);

    expect(await connecting).toBe(true);
  });
});

describe("a dead or closed link", () => {
  it("a failed write rejects the command at once instead of waiting out the timeout", async () => {
    const { engine, port } = await connected();
    port.breakWrites(new Error("device gone"));

    const out = await settle(engine.sendCommand("G0 X1"), 500);

    expect(out.state).toBe("rejected");
    expect((out as { error: Error }).error.message).toMatch(/device gone/);
  });

  it("the queue is clean after a failed write — the next command gets its own reply", async () => {
    const { engine, port } = await connected();
    port.breakWrites(new Error("device gone"));
    await settle(engine.sendCommand("G0 X1"), 500);

    port.repairWrites();
    ackingExcept(port, /^$/);
    const next = await settle(engine.sendCommand("G0 X2"));

    expect(next).toEqual({ state: "resolved", value: "ok" });
  });

  it("disconnect cancels a command that is waiting for its reply, at once", async () => {
    const { engine, port } = await connected();
    port.onWrite = () => {}; // never answers
    const waiting = settle(engine.sendCommand("G4 P5"));
    await vi.waitFor(() => expect(port.wire).toContain("G4 P5"));

    await engine.disconnect();
    const out = await waiting;

    expect(out.state).toBe("rejected");
    expect((out as { error: Error }).error).toBeInstanceOf(CommandCancelledError);
  });

  it("after a command times out and the controller is reset, the next one gets its own reply (the control)", async () => {
    const { engine, port } = await connected();
    port.onWrite = () => {}; // G0 X1 is never answered
    const slow = await settle(engine.sendCommand("G0 X1", 60));
    expect(slow.state).toBe("rejected");
    expect((slow as { error: Error }).error.message).toMatch(/timed out/);

    ackingExcept(port, /^$/);
    await engine.reset();
    const next = await settle(engine.sendCommand("G0 X2"));

    expect(next).toEqual({ state: "resolved", value: "ok" });
  });

  it("a command sent with no port open fails at once instead of waiting out the timeout", async () => {
    const engine = new WebSerialEngine({ bootWaitMs: 0 }); // never connected

    const out = await settle(engine.sendCommand("G0 X1"), 500);

    expect(out.state).toBe("rejected");
    expect((out as { error: Error }).error.message).toMatch(/not open/);
  });

  it("emergencyStop on a dead port still completes — the STOP handler must never throw", async () => {
    const { engine, port } = await connected();
    port.breakWrites(new Error("device gone"));

    const out = await settle(engine.emergencyStop(), 500);

    expect(out.state).toBe("resolved");
  });

  it("connect gives the port back if the handshake write fails", async () => {
    const port = new FakePort();
    port.onWrite = () => {};
    const engine = new WebSerialEngine({ bootWaitMs: 0 });
    engines.push(engine);
    const realOpen = port.open.bind(port);
    port.open = async (options?: unknown) => {
      await realOpen(options);
      port.breakWrites(new Error("device gone")); // dies right after it opens
    };

    const out = await settle(engine.connect(115200, port), 2000);

    expect(out.state).toBe("rejected");
    expect(engine.isConnected()).toBe(false);
    expect(port.closed).toBe(true);
  });
});

describe("when a job stops on an error", () => {
  // When the app stops sending, the controller keeps whatever it had already queued (about
  // 16 moves in stock GRBL), and `error:N` rejects only the bad line. Left alone, the machine
  // finishes those moves with the spindle on, under a message that says the job stopped. So
  // the engine feed-holds it: the machine stops where it is, and — unlike a reset — keeps its
  // position, so the operator decides what happens next.

  it("a controller error holds the machine where it is, and says so", async () => {
    const { engine, port } = await connected();
    port.onWrite = (chunk) => {
      if (chunk.startsWith("G21")) port.push("error:20\r\n");
    };

    const out = await settle(engine.streamProgram("G21\nG90\n"));

    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.held).toBe(true);
    expect(port.written).toContain("!"); // the hold, on its own
    // A reset would lose the position a hold keeps. (The connect handshake sent one long
    // before the job; what matters is that none follows the error.)
    expect(wireFrom(port, "G21")).not.toContain("\x18");
  });

  it("does not claim a hold it could not send", async () => {
    const { engine, port } = await connected();
    port.onWrite = (chunk) => {
      if (!chunk.startsWith("G21")) return;
      port.breakWrites(new Error("device gone")); // the link dies as the error comes back
      port.push("error:20\r\n");
    };

    const out = await settle(engine.streamProgram("G21\nG90\n"));

    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.held).toBe(false);
  });

  it("a line an idle controller never answers times out, and holds too", async () => {
    const { engine, port } = await connected({ commandTimeoutMs: 60 });
    port.onWrite = (chunk) => {
      if (chunk.startsWith("G21")) report(port, "Idle"); // idle, yet no ok: the reply is lost
    };

    const out = await settle(engine.streamProgram("G21\nG90\n"));

    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.error).toMatch(/timed out/);
    expect(progress.held).toBe(true);
    expect(port.written).toContain("!");
  });

  it("a reset from outside the stream ends it as an error, with nothing left to hold", async () => {
    const { engine, port } = await connected();
    ackingExcept(port, /^G1 X2/);
    const job = engine.streamProgram("G1 X1\nG1 X2\nG1 X3\n");
    await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));

    await engine.reset(); // not abortStream: the stream is never told it was stopped
    const out = await settle(job);

    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.error).toMatch(/controller reset/);
    expect(progress.held).toBe(false);
    expect(wireFrom(port, "G1 X2")).toContain("\x18"); // the reset itself went out after the job began
    expect(port.written).not.toContain("!");
  });
});

describe("a slow reply is not a lost one", () => {
  // GRBL withholds an `ok` while its planner is full, until the oldest block finishes, so a
  // healthy job can wait longer than any fixed timeout on one slow move. A controller that
  // reports Run is working. One that says Idle yet owes a reply has lost it.
  const BUSY = ["Run", "Jog", "Home", "Hold", "Door", "Tool"];

  it.each(BUSY)("keeps waiting while the controller reports %s", async (state) => {
    const { engine, port } = await connected({ commandTimeoutMs: 80 });
    port.onWrite = () => {}; // the ok is withheld
    const reporting = setInterval(() => report(port, state), 25);
    try {
      const command = engine.sendCommand("G1 X1");

      const early = await settle(command, 400); // five times the timeout
      expect(early).toEqual({ state: "pending" });

      port.push("ok\r\n"); // the late reply
      expect(await settle(command, 500)).toEqual({ state: "resolved", value: "ok" });
    } finally {
      clearInterval(reporting);
    }
  });

  it("gives up on a controller that is idle yet still owes a reply (the control)", async () => {
    const { engine, port } = await connected({ commandTimeoutMs: 80 });
    port.onWrite = () => {};
    const reporting = setInterval(() => report(port, "Idle"), 25);
    try {
      const out = await settle(engine.sendCommand("G1 X1"), 400);

      expect(out.state).toBe("rejected");
      expect((out as { error: Error }).error.message).toMatch(/timed out/);
    } finally {
      clearInterval(reporting);
    }
  });

  it("gives up when the reports stop, whatever the last one said", async () => {
    const { engine, port } = await connected({ commandTimeoutMs: 80 });
    port.onWrite = (chunk) => {
      if (chunk.startsWith("G1 X1")) report(port, "Run"); // one report, then silence
    };

    const out = await settle(engine.sendCommand("G1 X1"), 500);

    expect(out.state).toBe("rejected");
    expect((out as { error: Error }).error.message).toMatch(/timed out/);
  });
});

describe("after a timeout, replies no longer line up", () => {
  // A reply is paired with a command by POSITION. Once a command has been given up on, its
  // reply may still come, late, and it would answer whatever is sent next: an unlock reported
  // done that never ran, a jog that "finished" before it started. GRBL has no request ids, so
  // there is no telling that reply apart. The engine stops sending lines instead, until a soft
  // reset, whose banner marks the point where replies line up again.

  /** Connected, with one command already timed out on a controller that went silent. */
  async function outOfStep(
    opts: WebSerialEngineOptions = {},
  ): Promise<{ engine: WebSerialEngine; port: FakePort }> {
    const { engine, port } = await connected({ commandTimeoutMs: 60, ...opts });
    port.onWrite = () => {}; // no reply, no status reports
    const lost = await settle(engine.sendCommand("G0 X1"), 500);
    expect((lost as { error: Error }).error.message).toMatch(/timed out/);
    return { engine, port };
  }

  it("the next command is refused at once, and never sent", async () => {
    const { engine, port } = await outOfStep();
    // The controller answers late, after the next line has gone: the reply is G0 X1's.
    port.onWrite = (chunk) => {
      if (chunk.startsWith("G0 X2")) port.push("ok\r\n");
    };

    const next = await settle(engine.sendCommand("G0 X2"), 300);

    expect(next.state).toBe("rejected");
    expect((next as { error: Error }).error.message).toMatch(/STOP/);
    expect(port.wire).not.toContain("G0 X2");
  });

  it("a hold still goes out: realtime bytes are never answered, so they can't be mis-paired", async () => {
    const { engine, port } = await outOfStep();
    const before = port.written.length;

    await engine.feedHold();

    expect(port.written.slice(before)).toContain("!");
  });

  it("a job started then is refused before its first line, and claims no hold", async () => {
    const { engine, port } = await outOfStep();
    const before = port.written.length;

    const out = await settle(engine.streamProgram("G21\nG90\n"), 500);

    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.held).toBe(false);
    expect(port.written.slice(before).join("")).not.toMatch(/G21|!/);
  });

  it("STOP brings it back: a reply from before the reset answers nothing, the banner opens the way", async () => {
    const { engine, port } = await outOfStep();

    await engine.reset();
    const next = engine.sendCommand("G0 X2");
    await sleep(50);
    expect(port.wire).not.toContain("G0 X2"); // held back until the controller says it has reset

    port.push("ok\r\n"); // G0 X1's late reply, from before the reset
    expect(await settle(next, 80)).toEqual({ state: "pending" });

    ackingExcept(port, /^$/);
    port.push(`${BANNER}\r\n`);
    expect(await settle(next)).toEqual({ state: "resolved", value: "ok" });
    expect(port.wire).toContain("G0 X2");
  });

  it("a controller that prints no banner still gets the command, after a short wait (the control)", async () => {
    const { engine, port } = await outOfStep({ resetWaitMs: 100 });

    await engine.reset();
    const next = engine.sendCommand("G0 X2");
    await sleep(30);
    expect(port.wire).not.toContain("G0 X2");

    port.onWrite = (chunk) => {
      if (chunk.startsWith("G0 X2")) port.push("ok\r\n");
    };
    expect(await settle(next, 500)).toEqual({ state: "resolved", value: "ok" });
  });

  it("a command waiting for the banner is cancelled by another STOP, and never sent", async () => {
    const { engine, port } = await outOfStep({ resetWaitMs: 100 });

    await engine.reset();
    const next = settle(engine.sendCommand("G0 X2"), 500);
    await sleep(20);
    await engine.emergencyStop();

    const out = await next;
    expect(out.state).toBe("rejected");
    expect((out as { error: Error }).error).toBeInstanceOf(CommandCancelledError);
    await sleep(150);
    expect(port.wire).not.toContain("G0 X2");
  });

  it("reconnecting brings it back too", async () => {
    const { engine, port } = await outOfStep();

    await engine.disconnect();
    await engine.connect(115200, port);
    ackingExcept(port, /^$/);

    expect(await settle(engine.sendCommand("G0 X2"))).toEqual({ state: "resolved", value: "ok" });
  });
});

describe("a job is complete when the machine stops, not when the last line is queued", () => {
  // An `ok` means the controller QUEUED the line. With the planner full, the last `ok` arrives
  // while up to a planner's worth of moves are still to run; on a grblHAL simulator the job read
  // "completed" with the machine moving for another 4.5 s.

  it("waits while the machine reports Run, and completes once it reports Idle", async () => {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    const machine = controller(port);
    const polling = setInterval(() => report(port, "Run"), 25); // the engine's own poll, sped up

    const job = engine.streamProgram("G1 X1\nG1 X2\n");
    await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));

    // Every line answered, the machine still moving: well past the quiet period, not complete.
    expect(await settle(job, 500)).toEqual({ state: "pending" });
    expect(engine.isStreamActive()).toBe(true);

    clearInterval(polling);
    machine.set("Idle");
    report(port, "Idle");
    const out = await settle(job);
    expect(out.state).toBe("resolved");
    expect((out as { value: StreamProgress }).value.status).toBe("completed");
    expect(engine.isStreamActive()).toBe(false);
  });

  it("a feed hold during the last moves keeps it waiting", async () => {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    const machine = controller(port);
    machine.set("Hold");
    const polling = setInterval(() => report(port, "Hold:0"), 25);
    try {
      const job = engine.streamProgram("G1 X1\n");
      expect(await settle(job, 500)).toEqual({ state: "pending" });
      clearInterval(polling);
      machine.set("Idle");
      report(port, "Idle");
      expect(((await settle(job)) as { value: StreamProgress }).value.status).toBe("completed");
    } finally {
      clearInterval(polling);
    }
  });

  it("an alarm during the last moves is an error, not a completion", async () => {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    const machine = controller(port);

    const job = engine.streamProgram("G1 X1\nG1 X2\n");
    await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));
    machine.set("Alarm");
    report(port, "Alarm");

    const out = await settle(job);
    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.error).toMatch(/alarm/i);
    expect(progress.currentGcodeLine).toBe("G1 X2"); // the dialog names a real line, not line N+1
  });

  // A machine that is reset after an alarm, or whose reset button is pressed, reports Idle again.
  // The queued moves are gone, so an Idle after either is not the end of the job.
  for (const [what, line, says] of [
    ["an ALARM line", "ALARM:1", /alarm/i],
    ["an Alarm report", "<Alarm|MPos:0.000,0.000,0.000|FS:0,0>", /alarm/i],
    ["a restart", BANNER, /restarted/i],
  ] as const) {
    for (const gap of [0, 300]) {
      it(`${what} and then Idle ${gap} ms later is an error, not a completion`, async () => {
        const { engine, port } = await connected({ drainQuietMs: 5000 });
        ackingExcept(port, /^$/);
        const job = engine.streamProgram("G1 X1\nG1 X2\n");
        await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));
        report(port, "Run");
        await sleep(80);
        port.push(`${line}\r\n`);
        if (gap) await sleep(gap);
        report(port, "Idle");
        const progress = ((await settle(job, 3000)) as { value: StreamProgress }).value;
        expect(progress.status).toBe("error");
        expect(progress.error).toMatch(says);
        expect(engine.isStreamActive()).toBe(false);
      });
    }

    it(`${what} on the way to a tool change ends the job, and asks for nothing`, async () => {
      const { engine, port } = await connected({ drainQuietMs: 5000 });
      ackingExcept(port, /^$/);
      const asked = vi.fn();
      const job = engine.streamProgram("G1 X1\nT2 M6\nG1 X2\n", { onToolChange: asked });
      await vi.waitFor(() => expect(port.wire).toContain("G1 X1"));
      report(port, "Run");
      await sleep(80);
      port.push(`${line}\r\n`);
      report(port, "Idle");
      const progress = ((await settle(job, 3000)) as { value: StreamProgress }).value;
      expect(progress.status).toBe("error");
      expect(progress.error).toMatch(says);
      expect(asked).not.toHaveBeenCalled();
    });
  }

  it("an alarm cleared while the bit was being changed does not fail the rest of the job", async () => {
    const { engine, port } = await connected({ drainQuietMs: 5000 });
    ackingExcept(port, /^$/);
    const asked = vi.fn();
    const job = engine.streamProgram("G1 X1\nT2 M6\nG1 X2\n", { onToolChange: asked });
    await vi.waitFor(() => expect(port.wire).toContain("G1 X1"));
    await sleep(80);
    report(port, "Idle");
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1), 3000);
    port.push("ALARM:5\r\n"); // a probe that touched nothing, then unlocked
    report(port, "Alarm");
    await sleep(80);
    report(port, "Idle");
    engine.resumeToolChange();
    await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));
    await sleep(100);
    report(port, "Idle");
    expect(((await settle(job, 3000)) as { value: StreamProgress }).value.status).toBe("completed");
  });

  it("STOP during the last moves ends it as aborted", async () => {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    controller(port); // stays Run
    const polling = setInterval(() => report(port, "Run"), 25);
    try {
      const job = engine.streamProgram("G1 X1\n");
      expect(await settle(job, 300)).toEqual({ state: "pending" });

      await engine.abortStream();
      expect(((await settle(job)) as { value: StreamProgress }).value.status).toBe("aborted");
    } finally {
      clearInterval(polling);
    }
  });

  it("a controller that goes quiet while it is moving is not taken for finished", async () => {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    report(port, "Run");
    await vi.waitFor(() => expect(engine.getStatus().state).toBe("Run"));
    ackingExcept(port, /^$/); // acks lines, answers `?` no more

    const job = engine.streamProgram("G1 X1\n");
    expect(await settle(job, 1000)).toEqual({ state: "pending" });
    report(port, "Idle");
    expect(((await settle(job)) as { value: StreamProgress }).value.status).toBe("completed");
  });
});

describe("a stop needs an Idle report after the last acknowledgement", () => {
  // One read can contain both a previous poll's answer and the move's ok. A fake
  // clock puts them in the same millisecond on every run.
  for (const [name, reply] of [
    ["no status", "ok\r\n"],
    ["Idle before ok in the same read", "<Idle|MPos:0,0,0|FS:0,0>\r\nok\r\n"],
  ] as const) {
    it.each(["completion", "tool change"])(`waits before %s with ${name}`, async (phase) => {
      const { engine, port } = await connectedOnFakeClock();
      port.onWrite = (chunk) => {
        if (withoutRealtime(chunk).trim()) port.push(reply);
      };
      const asked = vi.fn();
      const notices: string[] = [];
      const change = phase === "tool change";
      const job = engine.streamProgram(change ? "G1 X10 F100\nT2M6\nG1 X20" : "G1 X10 F100", {
        onToolChange: asked,
        onProgress: (p) => {
          if (p.notice) notices.push(p.notice);
        },
      });

      await vi.advanceTimersByTimeAsync(4000);
      expect(port.wire).toContain("G1 X10 F100\n?");
      expect(engine.isStreamActive()).toBe(true);
      expect(asked).not.toHaveBeenCalled();
      expect(notices.at(-1)).toMatch(/STOP/);

      report(port, "Idle");
      await vi.advanceTimersByTimeAsync(100);
      if (change) {
        expect(asked).toHaveBeenCalledTimes(1);
        expect(port.wire).not.toContain("G1 X20");
        engine.resumeToolChange();
        await vi.advanceTimersByTimeAsync(100);
        expect(port.wire).toContain("G1 X20");
        expect(engine.isStreamActive()).toBe(true);
        report(port, "Idle");
        await vi.advanceTimersByTimeAsync(100);
      }
      await expect(job).resolves.toMatchObject({ status: "completed" });
    });
  }

  it("accepts a new Idle in the same millisecond when it answers the post-move poll", async () => {
    const { engine, port } = await connectedOnFakeClock();
    port.onWrite = (chunk) => {
      if (withoutRealtime(chunk).trim()) port.push("ok\r\n");
      if (chunk === "?") report(port, "Idle");
    };
    const job = engine.streamProgram("G1 X10 F100");
    await vi.advanceTimersByTimeAsync(100);
    expect(engine.isStreamActive()).toBe(false);
    await expect(job).resolves.toMatchObject({ status: "completed" });
  });

  it.each(["Check", "Sleep"])("keeps waiting on a fresh %s until STOP", async (state) => {
    const { engine, port } = await connectedOnFakeClock();
    controller(port).set(state);
    const job = engine.streamProgram("G1 X10 F100");
    await vi.advanceTimersByTimeAsync(500);
    expect(engine.getStatus().state).toBe(state);
    expect(engine.isStreamActive()).toBe(true);
    const stop = engine.abortStream();
    await vi.advanceTimersByTimeAsync(2000);
    await stop;
    await expect(job).resolves.toMatchObject({ status: "aborted" });
  });
});

describe("the cable pulled", () => {
  it("the stream ending marks the port disconnected", async () => {
    const { engine, port } = await connected();
    const dropped = vi.fn();
    engine.onDisconnect(dropped);

    port.endRead();

    await vi.waitFor(() => expect(engine.isConnected()).toBe(false));
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(engine.getStatus().state).toBe("Disconnected");
  });

  it("a fatal read error does too — what unplugging a real port looks like", async () => {
    const { engine, port } = await connected();

    port.unplug();

    await vi.waitFor(() => expect(engine.isConnected()).toBe(false));
    expect(engine.getStatus().state).toBe("Disconnected");
  });

  it("a job running when the device goes ends at once, with the reason", async () => {
    const { engine, port } = await connected();
    ackingExcept(port, /^G1 X2/);
    const job = engine.streamProgram("G1 X1\nG1 X2\nG1 X3\n");
    await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));

    port.unplug();
    const out = await settle(job);

    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.error).toMatch(/USB device disconnected/);
    expect(progress.held).toBe(false); // there is nothing to send a hold to
  });

  it("the browser's disconnect event ends the connection — for this port only", async () => {
    const handlers: ((ev: { target: unknown }) => void)[] = [];
    const serial = {
      addEventListener: vi.fn((type: string, handler: (ev: { target: unknown }) => void) => {
        if (type === "disconnect") handlers.push(handler);
      }),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal("navigator", { serial });
    const { engine, port } = await connected();
    expect(handlers).toHaveLength(1);

    handlers[0]({ target: new FakePort() }); // some other device was unplugged
    await sleep(60);
    expect(engine.isConnected()).toBe(true);

    handlers[0]({ target: port }); // this one
    await vi.waitFor(() => expect(engine.isConnected()).toBe(false));
    expect(serial.removeEventListener).toHaveBeenCalledWith("disconnect", handlers[0]);
  });
});

describe("status polling", () => {
  const polls = (port: FakePort): number => port.written.filter((c) => c === "?").length;

  it("polls once a second while the machine is idle", async () => {
    const { port } = await connectedOnFakeClock();

    await vi.advanceTimersByTimeAsync(3000);

    expect(polls(port)).toBe(3);
  });

  it("polls four times a second while the machine is moving, and relaxes when it stops", async () => {
    const { port } = await connectedOnFakeClock();
    report(port, "Run");
    await vi.advanceTimersByTimeAsync(1000); // the first, slow tick: it sees Run
    const before = polls(port);

    await vi.advanceTimersByTimeAsync(1000);
    expect(polls(port) - before).toBe(4); // 250 ms apart

    report(port, "Idle");
    await vi.advanceTimersByTimeAsync(250); // one more quick tick, which sees Idle
    const settled = polls(port);
    await vi.advanceTimersByTimeAsync(2000);
    expect(polls(port) - settled).toBe(2); // back to once a second
  });

  it("polling a dead port raises no unhandled rejection", async () => {
    const { port } = await connectedOnFakeClock();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      port.breakWrites(new Error("device gone"));
      await vi.advanceTimersByTimeAsync(1000); // one status poll
      vi.useRealTimers();
      await sleep(50); // let any unhandled rejection surface
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("a [MSG:ERR line is an explanation, not a reply", () => {
  // FluidNC prints `[MSG:ERR: ...]` beside the `error:N` that is the actual reply (its issue
  // tracker shows `error:2` then `[MSG:ERR: Bad GCode number format]`, and the reverse order), and
  // prints them unprompted: configuration warnings, storage and network problems. Counted as a
  // reply, one pops the waiter of whichever command is pending, and from then on the stream runs a
  // line ahead of the controller and every error lands on the wrong line.

  it("an unprompted [MSG:ERR line does not answer the command that is waiting", async () => {
    const { engine, port } = await connected();
    const first = engine.sendCommand("G21");
    await vi.waitFor(() => expect(port.wire).toContain("G21"));

    port.push("[MSG:ERR: Ignored key durection]\r\n"); // a configuration warning: nobody's reply

    // The old code resolved the command right here, with the warning as its "reply".
    expect(await settle(first, 150)).toEqual({ state: "pending" });
    port.push("ok\r\n");
    expect(await settle(first)).toEqual({ state: "resolved", value: "ok" });
  });

  it("a stream is not pushed a line ahead of the controller by one", async () => {
    const { engine, port } = await connected();
    port.onWrite = (chunk) => {
      if (!chunk.startsWith("G21")) return; // G90 and G0 X1 are never answered: the controller is busy
      port.push("[MSG:ERR: Ignored key durection]\r\n"); // a warning in the middle of G21...
      setTimeout(() => port.push("ok\r\n"), 40); // ...and G21's own reply, a moment later
    };

    const job = engine.streamProgram("G21\nG90\nG0 X1\n");
    await vi.waitFor(() => expect(port.wire).toContain("G90")); // sent once G21 was really answered
    await sleep(200); // every chance for the engine to run ahead

    // G90 has had no reply, so the engine must still be waiting on it. With the warning counted as
    // a reply, G21's real ok answered G90 early and G0 X1 had already gone out.
    expect(port.wire).not.toContain("G0 X1");

    await engine.abortStream();
    await settle(job);
  });

  // Both orders occur in FluidNC's own logs. Only the message-first one tells old code from new (the
  // old code took the message as the reply); the error-first one is the control that the ordinary
  // case, and the logging, are unchanged.
  it.each([
    ["error first", "error:2\r\n[MSG:ERR: Bad GCode number format]\r\n"],
    ["message first", "[MSG:ERR: Bad GCode number format]\r\nerror:2\r\n"],
  ])("the explanation beside an error:N is logged, and the error:N alone answers the line (%s)", async (_order, reply) => {
    const { engine, port } = await connected();
    const logged: string[] = [];
    engine.onLog((line) => logged.push(line));
    port.onWrite = (chunk) => {
      if (chunk.startsWith("G21")) port.push(reply);
    };

    const out = await settle(engine.streamProgram("G21\nG90\n"));

    const progress = (out as { value: StreamProgress }).value;
    expect(progress.status).toBe("error");
    expect(progress.error).toBe("Controller error:2"); // the error:N, not the explanation
    expect(port.wire).not.toContain("G90"); // it stopped on the first line, as for any error
    expect(logged).toContain("[MSG:ERR: Bad GCode number format]"); // still shown to the operator
  });
});

describe("a manual tool change", () => {
  const PROGRAM = "G1 X1\n; *** Manual tool change to T2 (dia 6.35mm) ***\nM0\nG1 X2\n";

  it("is asked for once the machine has stopped, with the size of the bit", async () => {
    const { engine, port } = await connected({ drainQuietMs: 5000 });
    const machine = controller(port);
    const asked = vi.fn();
    const job = engine.streamProgram(PROGRAM, { onToolChange: asked });
    const polling = setInterval(() => report(port, "Run"), 25);
    await vi.waitFor(() => expect(port.wire).toContain("G1 X1"));
    await sleep(300);
    clearInterval(polling);
    expect(asked, "its move is acknowledged, but it is still moving").not.toHaveBeenCalled();

    machine.set("Idle");
    report(port, "Idle");
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(asked.mock.calls[0][0]).toMatchObject({ toolNumber: 2, diameter: 6.35 });
    engine.resumeToolChange();
    expect(((await settle(job, 3000)) as { value: StreamProgress }).value.status).toBe("completed");
    expect(port.wire).toContain("G1 X2");
  });

  /** Connected to a controller that has said it is moving, and then answers `?` no more. */
  async function goneQuiet(): Promise<{ engine: WebSerialEngine; port: FakePort }> {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    report(port, "Run");
    await vi.waitFor(() => expect(engine.getStatus().state).toBe("Run"));
    ackingExcept(port, /^$/);
    return { engine, port };
  }

  it("is not asked for when the controller goes quiet while it is moving", async () => {
    const { engine, port } = await goneQuiet();
    const asked = vi.fn();
    const notices: (string | undefined)[] = [];
    const job = engine.streamProgram(PROGRAM, {
      onToolChange: asked,
      onProgress: (p) => notices.push(p.notice),
    });
    await vi.waitFor(() => expect(notices.at(-1)).toMatch(/may still be moving/), 3000);
    await sleep(600); // three quiet periods more
    expect(asked).not.toHaveBeenCalled();

    // It is heard again, still moving, and then stopped: now the bit can be changed.
    report(port, "Run");
    await vi.waitFor(() => expect(notices.at(-1)).toMatch(/before the tool change/));
    expect(asked).not.toHaveBeenCalled();
    report(port, "Idle");
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1), 3000);
    engine.resumeToolChange();
    await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));
    await sleep(100);
    report(port, "Idle"); // the end of the job waits for a report too
    expect(((await settle(job, 3000)) as { value: StreamProgress }).value.status).toBe("completed");
  });

  it("STOP ends the wait for a controller that has gone quiet", async () => {
    const { engine } = await goneQuiet();
    const asked = vi.fn();
    const job = engine.streamProgram(PROGRAM, { onToolChange: asked });
    expect(await settle(job, 700)).toEqual({ state: "pending" });
    await engine.abortStream();
    expect(((await settle(job, 3000)) as { value: StreamProgress }).value.status).toBe("aborted");
    expect(asked).not.toHaveBeenCalled();
  });

  it("an alarm on the way to it ends the job, and asks for nothing", async () => {
    const { engine, port } = await connected({ drainQuietMs: 5000 });
    controller(port).set("Alarm");
    const asked = vi.fn();
    const out = await settle(engine.streamProgram(PROGRAM, { onToolChange: asked }), 3000);
    expect((out as { value: StreamProgress }).value.status).toBe("error");
    expect(asked).not.toHaveBeenCalled();
    expect(engine.isStreamActive()).toBe(false);
  });

  it("the size is read from the program's own sign too, and T2M6 is a change to T2", async () => {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    controller(port).set("Idle");
    const asked = vi.fn();
    const job = engine.streamProgram("T2M6 (\u23006mm)\nG1 X2\n", { onToolChange: asked });
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1), 3000);
    expect(asked.mock.calls[0][0]).toMatchObject({ toolNumber: 2, diameter: 6 });
    expect(port.wire).not.toContain("T2M6");
    engine.resumeToolChange();
    await settle(job, 3000);
  });

  it("a job waiting at one ends when the port closes, and sends nothing to the next connection", async () => {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    controller(port).set("Idle");
    const asked = vi.fn();
    const job = engine.streamProgram(PROGRAM, { onToolChange: asked });
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1), 3000);

    await engine.disconnect();
    const next = new FakePort();
    await engine.connect(115200, next);
    controller(next).set("Idle");
    engine.resumeToolChange(); // the button is still on the screen

    const out = await settle(job, 3000);
    expect((out as { value: StreamProgress }).value).toMatchObject({ status: "error" });
    await sleep(100);
    expect(next.wire).not.toContain("G1 X2");
    expect(engine.isStreamActive()).toBe(false);
  });

  it("nor does a paused job", async () => {
    const { engine, port } = await connected({ drainQuietMs: 200 });
    controller(port).set("Idle");
    const seen: string[] = [];
    const lines = Array.from({ length: 60 }, (_, i) => `G1 X${i + 1}`).join("\n");
    const job = engine.streamProgram(lines, { onProgress: (p) => seen.push(p.status) });
    await vi.waitFor(() => expect(port.wire).toContain("G1 X2"));
    await engine.feedHold();
    await vi.waitFor(() => expect(seen).toContain("paused"));

    await engine.disconnect();
    const next = new FakePort();
    await engine.connect(115200, next);
    controller(next).set("Idle");
    const out = await settle(job, 3000);
    expect((out as { value: StreamProgress }).value.status).toBe("error");
    await sleep(300);
    expect(next.wire).not.toContain("G1 X");
  });
});
