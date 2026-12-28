/**
 * Direct Machine Connection via Web Serial API (`navigator.serial`).
 *
 * Provides USB/serial connection, real-time DRO status parsing (GRBL / FluidNC / Marlin),
 * jogging ($J=G91...), axis zeroing (G10 L20 P1), touch plate Z-probing (G38.2),
 * and ping-pong G-code streaming with dual-mode tool change support (ATC pass-through vs
 * manual tool change pause with in-place jog & probe).
 */

import { lexWords } from "../cam/gcodeWords";

export interface MachineCoordinates {
  x: number;
  y: number;
  z: number;
  a?: number;
}

export type MachineState =
  | "Idle"
  | "Run"
  | "Hold"
  | "Jog"
  | "Alarm"
  | "Door"
  | "Check"
  | "Home"
  | "Sleep"
  /** grblHAL's state while a tool change is pending. */
  | "Tool"
  | "Disconnected"
  | "Unknown";

export interface MachineStatus {
  state: MachineState;
  /** Work position (WPos) — coordinates relative to the active work origin (G54). */
  wpos: MachineCoordinates;
  /** Machine position (MPos) — absolute coordinates relative to machine home. */
  mpos: MachineCoordinates;
  feedRate: number;
  spindleSpeed: number;
  /** Active pins (e.g. 'P' for probe triggered, 'X', 'Y', 'Z' for limit switches). */
  pins: string;
  /** Planner and RX buffer availability if reported by controller. */
  buffer?: { plan: number; rx: number };
  raw?: string;
}

export interface StreamProgress {
  currentLine: number;
  totalLines: number;
  percent: number;
  elapsedSeconds: number;
  estimatedSeconds: number;
  status: "idle" | "streaming" | "paused" | "tool_change" | "completed" | "aborted" | "error";
  currentGcodeLine: string;
  activeTool?: number;
  error?: string;
  /**
   * On `status: "error"`: true when the engine told the machine to feed-hold so it stops
   * where it is, rather than finishing the moves it had already queued. False when it
   * could not (the link is gone), so a message never claims a hold that did not happen.
   */
  held?: boolean;
  /** What the job is waiting for, when that is not the line it is on. */
  notice?: string;
}

export interface ToolChangeInfo {
  toolNumber: number;
  toolName?: string;
  diameter?: number;
  spindleSpeed?: number;
  lineIndex: number;
  previousPos: MachineCoordinates;
}

export interface StreamOptions {
  hasToolChanger?: boolean;
  onProgress?: (p: StreamProgress) => void;
  onToolChange?: (info: ToolChangeInfo) => void;
  onLog?: (line: string, direction: "in" | "out") => void;
}

export interface WebSerialEvents {
  onStatus?: (status: MachineStatus) => void;
  onLog?: (line: string, direction: "in" | "out") => void;
  onDisconnect?: () => void;
  onError?: (err: Error) => void;
}

/** Check if Web Serial API is available in the current browser/context. */
export function isWebSerialSupported(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

/**
 * The states a controller reports in `<State|...>`. A report naming anything else is not a
 * status report (partial text, a log line with brackets), so it is left for the line handler.
 */
const VALID_GRBL_STATES = new Set<string>([
  "Idle",
  "Run",
  "Hold",
  "Jog",
  "Alarm",
  "Door",
  "Check",
  "Home",
  "Sleep",
  "Tool",
]);

/**
 * States in which the controller is working, or waiting on the operator, so a command's `ok`
 * can legitimately be late: GRBL withholds it while its planner is full, until the oldest
 * queued block finishes. A late reply in these states is expected; a missing one is not.
 */
const BUSY_STATES: ReadonlySet<string> = new Set(["Run", "Jog", "Home", "Hold", "Door", "Tool"]);

/** States in which the position on screen is changing, so it is worth polling faster. */
const MOVING_STATES: ReadonlySet<string> = new Set(["Run", "Jog", "Home"]);

/** Status poll period: quick while the machine moves (the DRO is being watched), slow otherwise. */
const POLL_MOVING_MS = 250;
const POLL_IDLE_MS = 1000;

/** Parse GRBL / FluidNC status reports: e.g. `<Idle|MPos:0.000,0.000,0.000|WPos:0.000,0.000,0.000|FS:500,1000|Pn:P>` */
export function parseGrblStatus(raw: string, prevStatus?: MachineStatus): MachineStatus | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("<") || !trimmed.endsWith(">")) return null;

  const inner = trimmed.slice(1, -1);
  const parts = inner.split("|");
  if (parts.length === 0) return null;

  // State is the first token, possibly with sub-state (e.g. "Hold:0")
  const stateRaw = parts[0].split(":")[0];
  const state = (stateRaw.charAt(0).toUpperCase() +
    stateRaw.slice(1).toLowerCase()) as MachineState;

  if (!VALID_GRBL_STATES.has(state)) return null;

  const wpos: MachineCoordinates = prevStatus ? { ...prevStatus.wpos } : { x: 0, y: 0, z: 0 };
  const mpos: MachineCoordinates = prevStatus ? { ...prevStatus.mpos } : { x: 0, y: 0, z: 0 };
  let feedRate = prevStatus?.feedRate ?? 0;
  let spindleSpeed = prevStatus?.spindleSpeed ?? 0;
  let pins = "";
  let buffer: { plan: number; rx: number } | undefined;

  let hasWpos = false;
  let hasMpos = false;
  const wco: MachineCoordinates = { x: 0, y: 0, z: 0 };
  let hasWco = false;

  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    const [key, val] = part.split(":");
    if (!key || !val) continue;

    if (key === "WPos") {
      const coords = val.split(",").map(Number);
      if (coords.length >= 3 && !coords.some(Number.isNaN)) {
        wpos.x = coords[0];
        wpos.y = coords[1];
        wpos.z = coords[2];
        if (coords.length >= 4) wpos.a = coords[3];
        hasWpos = true;
      }
    } else if (key === "MPos") {
      const coords = val.split(",").map(Number);
      if (coords.length >= 3 && !coords.some(Number.isNaN)) {
        mpos.x = coords[0];
        mpos.y = coords[1];
        mpos.z = coords[2];
        if (coords.length >= 4) mpos.a = coords[3];
        hasMpos = true;
      }
    } else if (key === "WCO") {
      const coords = val.split(",").map(Number);
      if (coords.length >= 3 && !coords.some(Number.isNaN)) {
        wco.x = coords[0];
        wco.y = coords[1];
        wco.z = coords[2];
        if (coords.length >= 4) wco.a = coords[3];
        hasWco = true;
      }
    } else if (key === "FS" || key === "F") {
      const fs = val.split(",").map(Number);
      if (fs.length >= 1 && !Number.isNaN(fs[0])) feedRate = fs[0];
      if (fs.length >= 2 && !Number.isNaN(fs[1])) spindleSpeed = fs[1];
    } else if (key === "Pn") {
      pins = val;
    } else if (key === "Bf") {
      const bf = val.split(",").map(Number);
      if (bf.length >= 2 && !Number.isNaN(bf[0]) && !Number.isNaN(bf[1])) {
        buffer = { plan: bf[0], rx: bf[1] };
      }
    }
  }

  // Calculate WPos from MPos - WCO or vice versa if only one was sent
  if (hasMpos && !hasWpos && hasWco) {
    wpos.x = mpos.x - wco.x;
    wpos.y = mpos.y - wco.y;
    wpos.z = mpos.z - wco.z;
    if (mpos.a !== undefined && wco.a !== undefined) wpos.a = mpos.a - wco.a;
  } else if (hasWpos && !hasMpos && hasWco) {
    mpos.x = wpos.x + wco.x;
    mpos.y = wpos.y + wco.y;
    mpos.z = wpos.z + wco.z;
    if (wpos.a !== undefined && wco.a !== undefined) mpos.a = wpos.a + wco.a;
  }

  return {
    state,
    wpos,
    mpos,
    feedRate,
    spindleSpeed,
    pins,
    buffer,
    raw: trimmed,
  };
}

/** Formats a GRBL jog command: $J=G91 G21 <axis><dist> F<feed> */
export function formatJogCommand(
  axis: "X" | "Y" | "Z" | "A",
  distance: number,
  feedRate: number,
): string {
  const ax = axis.toUpperCase();
  const d = distance >= 0 ? `+${distance.toFixed(4)}` : distance.toFixed(4);
  const f = Math.max(1, Math.round(feedRate));
  return `$J=G91 G21 ${ax}${d} F${f}`;
}

/** Formats axis zeroing command: G10 L20 P1 <axis>0 */
export function formatZeroCommand(axis?: "X" | "Y" | "Z" | "A"): string {
  if (!axis) return "G10 L20 P1 X0 Y0 Z0";
  return `G10 L20 P1 ${axis.toUpperCase()}0`;
}

/**
 * Strips G-code comments from a line:
 * - Comments in parentheses: (comment)
 * - Semicolon comments: ; comment to end of line
 * Preserves internal manual tool change markers: "; *** Manual tool change"
 */
export function stripGcodeLine(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("; *** Manual tool change")) {
    return trimmed;
  }
  // Strip comments in parentheses: (comment)
  let s = trimmed.replace(/\([^)]*\)/g, "");
  // Strip comments after semicolon: ; comment
  const semiIdx = s.indexOf(";");
  if (semiIdx !== -1) {
    s = s.slice(0, semiIdx);
  }
  return s.trim();
}

/**
 * Checks if an incoming serial line represents a command completion or error response
 * from GRBL, FluidNC, Marlin, or compatible controllers.
 *
 * `[MSG:ERR: ...]` is deliberately NOT a reply. FluidNC prints it as an EXPLANATION beside the
 * `error:N` that is the actual reply (its own issue tracker shows `error:2` then
 * `[MSG:ERR: Bad GCode number format]`, and `error:177` then `[MSG:ERR: Flow Control Not
 * Executing Macro]`, so both orders occur), and it prints them unprompted too (configuration
 * warnings, storage and network problems). Counted as a reply, one pops the waiter of whatever
 * command happens to be pending, and from then on every reply lands one waiter early and the
 * stream runs a line ahead of the controller. Left out, a controller that answered a failure
 * with ONLY a message would hit the command timeout, which is loud where the desync is silent.
 * The line is still logged.
 */
export function isCommandResponse(line: string): boolean {
  const trimmed = line.trim();
  const lower = trimmed.toLowerCase();
  return (
    lower === "ok" ||
    lower.startsWith("ok ") ||
    lower.startsWith("ok:") ||
    lower.startsWith("error:") ||
    lower.startsWith("error ") ||
    lower.startsWith("alarm:") ||
    lower.startsWith("alarm ") ||
    lower.startsWith("echo:unknown command")
  );
}

/**
 * Checks if a controller response indicates an error or alarm condition.
 */
export function isControllerError(res: string): boolean {
  const lower = res.trim().toLowerCase();
  return (
    lower.startsWith("error:") ||
    lower.startsWith("error ") ||
    lower.startsWith("alarm:") ||
    lower.startsWith("alarm ") ||
    lower.startsWith("[msg:err") ||
    lower.startsWith("echo:unknown command")
  );
}

/**
 * A command that was still waiting for its reply when the controller was reset,
 * the job was stopped or the port closed — so no reply is coming.
 *
 * Its own type because code that answers a failed command by sending MORE
 * (`probeZ`'s retract) must not do so for this one: the operator has just
 * stopped the machine, and nothing should be sent after that unasked.
 */
export class CommandCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandCancelledError";
  }
}

/**
 * A line refused without being sent, because an earlier command timed out and its reply may
 * still be on the way. Replies are paired with commands by position, so that late reply would
 * answer this one. A soft reset (STOP) or reconnecting puts the link back in step.
 */
export class ControllerOutOfStepError extends Error {
  constructor(lostCommand: string) {
    super(
      `The controller did not answer "${lostCommand}", so its replies can no longer be matched ` +
        "to commands. Press STOP to reset it, or reconnect, before sending anything else.",
    );
    this.name = "ControllerOutOfStepError";
  }
}

/** The line GRBL, grblHAL and FluidNC all print on coming back from a reset: "Grbl 1.1h ['$' for help]". */
const RESET_BANNER = /^grbl/i;

export interface WebSerialEngineOptions {
  /**
   * How long `connect()` waits after opening the port before it talks to the
   * controller. Opening a port toggles DTR, which reboots an Arduino-class board,
   * and bytes sent while it boots are lost. Default 1000.
   */
  bootWaitMs?: number;
  /**
   * How long a command may go unanswered before it is abandoned. Default 30 000. The clock
   * only runs out while the controller is NOT reporting itself busy (see `BUSY_STATES`): a
   * reply that is merely late from a machine that says it is cutting is not a lost one.
   */
  commandTimeoutMs?: number;
  /** Silence before warning the operator while waiting for Idle. Default 1500 ms. */
  drainQuietMs?: number;
  /**
   * After a soft reset, how long line commands wait for the controller's banner before they
   * are sent anyway. Default 1500. Replies that arrive before the banner belong to commands
   * sent before the reset; holding new lines back until then keeps them from being paired with
   * one. Only a controller that prints no banner ever waits this out.
   */
  resetWaitMs?: number;
}

/** One command waiting for its `ok` / `error`. See {@link WebSerialEngine.pendingResponses}. */
interface PendingCommand {
  command: string;
  resolve: (reply: string) => void;
  reject: (err: Error) => void;
}

/**
 * Controller class managing Web Serial communications, status polling,
 * jogging, origin setup, probing, and program streaming.
 */
export class WebSerialEngine {
  // Use any to represent browser SerialPort / ReadableStream without requiring @types/w3c-web-serial
  private port: any = null;
  private reader: any = null;
  private readAbortController: AbortController | null = null;
  private readLoopPromise: Promise<void> | null = null;

  private pollTimer: any = null;
  private statusListeners: Set<(s: MachineStatus) => void> = new Set();
  private logListeners: Set<(line: string, dir: "in" | "out") => void> = new Set();
  private disconnectListeners: Set<() => void> = new Set();

  private lastStatus: MachineStatus = {
    state: "Disconnected",
    wpos: { x: 0, y: 0, z: 0 },
    mpos: { x: 0, y: 0, z: 0 },
    feedRate: 0,
    spindleSpeed: 0,
    pins: "",
  };

  // Streaming State
  private isStreaming = false;
  private isPaused = false;
  private isToolChangePaused = false;
  private streamAbortRequested = false;
  private toolChangeResolver: (() => void) | null = null;
  /**
   * Which stream may send. Stepped when one starts and when the port closes, so a job that
   * was waiting (at a tool change, above all) when the cable came out finds that its turn is
   * over, and does not send its remaining lines to whatever is connected next.
   */
  private streamSession = 0;
  /**
   * Commands waiting for a reply, oldest first. GRBL has no request ids, so a
   * reply is paired with a command purely by POSITION here: a waiter left behind
   * (a soft reset drops the controller's input; the port closes) does not just
   * hang, it takes the reply meant for the NEXT command and every reply after
   * that lands one waiter early. {@link flushPending} removes waiters that will
   * never be answered.
   */
  private pendingResponses: PendingCommand[] = [];
  private readonly bootWaitMs: number;
  private readonly commandTimeoutMs: number;
  private readonly drainQuietMs: number;
  private readonly resetWaitMs: number;
  /**
   * The command that timed out, while its reply may still come. Set, every line command is
   * refused (see {@link ControllerOutOfStepError}); a soft reset or a new connection clears it.
   */
  private outOfStep: string | null = null;
  /** Settles when the controller has printed its banner after a soft reset (or `resetWaitMs` passed). */
  private resync: Promise<void> | null = null;
  private endResync: (() => void) | null = null;
  /** Counts soft resets, so a command that was waiting for one banner knows another reset overtook it. */
  private resetCount = 0;
  /** Status updates can arrive in the same millisecond as an acknowledgement. */
  private statusSequence = 0;
  /**
   * Alarms and restarts heard, and what the last one was. Counted as they arrive, because the
   * state is soon Idle again: a machine that was reset has dropped its queued moves and stands
   * still, which looks exactly like a machine that finished them.
   */
  private faults = 0;
  private lastFault: "alarm" | "restart" = "alarm";
  /** `navigator.serial`, and the listener that notices the cable being pulled. */
  private serialApi: any = null;
  private serialDisconnectHandler: ((ev: Event) => void) | null = null;

  constructor(opts: WebSerialEngineOptions = {}) {
    this.bootWaitMs = opts.bootWaitMs ?? 1000;
    this.commandTimeoutMs = opts.commandTimeoutMs ?? 30000;
    this.drainQuietMs = opts.drainQuietMs ?? 1500;
    this.resetWaitMs = opts.resetWaitMs ?? 1500;
  }

  /**
   * True while the port is open — not "the controller has answered". Gating on
   * a reply stopped the status poll from ever starting: the one `?` sent on
   * open lands while an Arduino GRBL board is still rebooting from the DTR
   * reset, so no reply came, so no further `?` was sent.
   */
  public isConnected(): boolean {
    return this.port !== null;
  }

  public isStreamActive(): boolean {
    return this.isStreaming;
  }

  public isPausedForToolChange(): boolean {
    return this.isToolChangePaused;
  }

  public getStatus(): MachineStatus {
    return { ...this.lastStatus };
  }

  public onStatus(cb: (s: MachineStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  public onLog(cb: (line: string, dir: "in" | "out") => void): () => void {
    this.logListeners.add(cb);
    return () => this.logListeners.delete(cb);
  }

  public onDisconnect(cb: () => void): () => void {
    this.disconnectListeners.add(cb);
    return () => this.disconnectListeners.delete(cb);
  }

  private emitStatus(s: MachineStatus): void {
    this.lastStatus = s;
    this.statusSequence++;
    if (s.state === "Alarm") this.noteFault("alarm");
    for (const cb of this.statusListeners) {
      try {
        cb(s);
      } catch (e) {
        console.error("[WebSerial] status callback error:", e);
      }
    }
  }

  private emitLog(line: string, dir: "in" | "out"): void {
    for (const cb of this.logListeners) {
      try {
        cb(line, dir);
      } catch (e) {
        console.error("[WebSerial] log callback error:", e);
      }
    }
  }

  /**
   * Request user permission and connect to a serial device.
   */
  public async connect(baudRate = 115200, existingPort?: any): Promise<boolean> {
    if (!isWebSerialSupported()) {
      throw new Error("Web Serial API is not supported in this browser.");
    }

    if (this.isConnected()) {
      await this.disconnect();
    }

    // A new connection starts with nothing owed, and the handshake below resets the controller.
    this.outOfStep = null;

    let opened = false;
    try {
      const serial = (navigator as any).serial;
      this.port = existingPort ?? (await serial.requestPort());
      if (!this.port) return false;

      await this.port.open({ baudRate });
      opened = true;

      // The browser announces a pulled cable; a read loop that merely goes quiet does not.
      this.watchForUnplug(serial);

      // Port is open; the controller has not spoken yet.
      this.emitStatus({ ...this.lastStatus, state: "Unknown" });

      this.readAbortRequested = false;
      this.readAbortController = new AbortController();
      this.readLoopPromise = this.startReadLoop();

      // Give controller 1 second to finish MCU boot sequence after DTR reset
      await new Promise((resolve) => setTimeout(resolve, this.bootWaitMs));

      // Start periodic status query ('?') at 1000ms interval
      this.startPolling();

      // Send soft-reset and query status to initialize handshake
      await this.writeRaw("\x18?\n");

      return true;
    } catch (err: any) {
      // Once open, the port holds a reader, a poll timer and a lock on the device;
      // dropping our reference to it would leave all three running against a port
      // nothing can reach again (the handshake write can fail now that writeRaw
      // reports failures instead of swallowing them).
      if (opened) await this.disconnect().catch(() => {});
      this.port = null;
      throw err;
    }
  }

  /**
   * Disconnect and release locks cleanly. `reason` names why in the error given to any
   * command that was still waiting ("Command cancelled (USB device disconnected): …").
   */
  public async disconnect(reason = "port closed"): Promise<void> {
    this.readAbortRequested = true;
    this.stopWatchingForUnplug();
    this.stopPolling();
    this.isStreaming = false;
    this.isPaused = false;
    this.isToolChangePaused = false;
    this.streamSession++;
    this.toolChangeResolver?.(); // it wakes to find its session over, and ends
    this.toolChangeResolver = null;
    // Nothing will answer a command now, and a waiter left in the queue would take
    // the first reply of the next connection.
    this.flushPending(reason);
    this.outOfStep = null;
    this.finishResync();

    if (this.readAbortController) {
      this.readAbortController.abort();
      this.readAbortController = null;
    }

    try {
      if (this.reader) {
        await this.reader.cancel();
        this.reader.releaseLock();
        this.reader = null;
      }
    } catch {
      /* ignore reader release errors */
    }

    if (this.readLoopPromise) {
      try {
        await this.readLoopPromise;
      } catch {
        /* ignore loop end errors */
      }
      this.readLoopPromise = null;
    }

    if (this.port) {
      try {
        await this.port.close();
      } catch (e) {
        console.warn("[WebSerial] Error closing port:", e);
      }
      this.port = null;
    }

    this.emitStatus({
      state: "Disconnected",
      wpos: { x: 0, y: 0, z: 0 },
      mpos: { x: 0, y: 0, z: 0 },
      feedRate: 0,
      spindleSpeed: 0,
      pins: "",
    });

    for (const cb of this.disconnectListeners) {
      try {
        cb();
      } catch {}
    }
  }

  /**
   * Poll status (`?`) — quickly while the machine is moving, so the position readout keeps up
   * with a jog or a cut, and once a second otherwise, so an idle link isn't kept busy. The
   * period is chosen from the last status each time round, so it follows the machine.
   */
  private startPolling(): void {
    this.stopPolling();
    const tick = () => {
      if (this.isConnected()) {
        // A failed status poll isn't worth reporting: the next command says so if the link is gone.
        this.writeRaw("?").catch(() => {});
      }
      this.pollTimer = setTimeout(tick, this.pollDelayMs());
    };
    this.pollTimer = setTimeout(tick, POLL_IDLE_MS);
  }

  private pollDelayMs(): number {
    return MOVING_STATES.has(this.lastStatus.state) ? POLL_MOVING_MS : POLL_IDLE_MS;
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /**
   * Notice the cable being pulled. The browser fires `disconnect` on `navigator.serial` with
   * the port as its target; nothing else tells us, because a dead port's reader just ends.
   * Without this the dialog keeps saying Connected, the position readout frozen.
   */
  private watchForUnplug(serial: any): void {
    if (typeof serial?.addEventListener !== "function") return;
    const port = this.port;
    const handler = (ev: Event) => {
      if (ev.target === port) void this.disconnect("USB device disconnected");
    };
    serial.addEventListener("disconnect", handler);
    this.serialApi = serial;
    this.serialDisconnectHandler = handler;
  }

  private stopWatchingForUnplug(): void {
    if (this.serialApi && this.serialDisconnectHandler) {
      this.serialApi.removeEventListener?.("disconnect", this.serialDisconnectHandler);
    }
    this.serialApi = null;
    this.serialDisconnectHandler = null;
  }

  private readAbortRequested = false;

  /**
   * Continuous background read loop with UTF-8 decoding and line buffering,
   * structured with MDN Web Serial auto-reacquire pattern.
   */
  private async startReadLoop(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";

    this.emitLog("Read loop started", "in");

    let streamEnded = false;
    while (this.port?.readable && !this.readAbortRequested) {
      try {
        this.reader = this.port.readable.getReader();
      } catch {
        break;
      }

      try {
        while (true) {
          const { value, done } = await this.reader.read();
          if (done) {
            // The readable closes only when the port does: the device is gone, or we closed it.
            streamEnded = true;
            break;
          }
          if (!value || value.length === 0) continue;

          buffer += decoder.decode(value, { stream: true });

          // 1. Extract any inline realtime status reports <...> anywhere in the buffer
          let searchFrom = 0;
          while (searchFrom < buffer.length) {
            const start = buffer.indexOf("<", searchFrom);
            if (start === -1) break;
            const end = buffer.indexOf(">", start);
            if (end === -1) break;
            const statusRaw = buffer.slice(start, end + 1);
            const parsed = parseGrblStatus(statusRaw, this.lastStatus);
            if (parsed) {
              buffer = buffer.slice(0, start) + buffer.slice(end + 1);
              this.emitStatus(parsed);
              searchFrom = start;
            } else {
              searchFrom = start + 1;
            }
          }

          // 2. Process complete lines separated by CR / LF
          while (true) {
            const lineEndIdx = buffer.search(/[\r\n]/);
            if (lineEndIdx === -1) break;
            const line = buffer.slice(0, lineEndIdx).trim();
            // Advance past any trailing \r or \n
            let advance = lineEndIdx + 1;
            while (
              advance < buffer.length &&
              (buffer[advance] === "\r" || buffer[advance] === "\n")
            ) {
              advance++;
            }
            buffer = buffer.slice(advance);

            if (line.length > 0) {
              this.handleIncomingLine(line);
            }
          }
        }
      } catch (err: any) {
        if (err.name !== "AbortError") {
          console.warn("[WebSerial] Read loop error:", err);
        }
      } finally {
        try {
          this.reader.releaseLock();
        } catch {}
        this.reader = null;
      }

      if (this.readAbortRequested || streamEnded) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // The loop only ends by itself when the stream does: the device was unplugged. Say so,
    // rather than leave the dialog "Connected" over a dead port. (disconnect() sets
    // readAbortRequested before anything else, so a deliberate disconnect never lands here.)
    if (!this.readAbortRequested) void this.disconnect("USB device disconnected");
  }

  private handleIncomingLine(line: string): void {
    // 1. Status reports <...> (if any arrived cleanly on their own line)
    if (line.startsWith("<") && line.endsWith(">")) {
      const parsed = parseGrblStatus(line, this.lastStatus);
      if (parsed) {
        this.emitStatus(parsed);
      }
      return;
    }

    this.emitLog(line, "in");

    if (RESET_BANNER.test(line)) {
      this.noteFault("restart");
      this.finishResync();
      return;
    }

    if (/^alarm[: ]/i.test(line)) this.noteFault("alarm");

    // 2. Response resolution for command promises
    if (isCommandResponse(line)) {
      const waiting = this.pendingResponses.shift();
      if (waiting) waiting.resolve(line);
    }
  }

  private noteFault(what: "alarm" | "restart"): void {
    this.faults++;
    this.lastFault = what;
  }

  private writeMutex: Promise<void> = Promise.resolve();

  /**
   * Send raw string or realtime single-byte characters directly to machine.
   *
   * Writes are serialised — a second `getWriter()` while one is held throws — and
   * the returned promise reports THIS write: it rejects when the port is gone or
   * the write fails, so `sendCommand` stops waiting for a line that never left.
   * The queue itself survives a failed write; one error must not poison every
   * later one. Callers that don't await this must `.catch` it.
   */
  public async writeRaw(data: string): Promise<void> {
    const bytes = new TextEncoder().encode(data);

    const write = this.writeMutex.then(async () => {
      if (!this.port?.writable) throw new Error("Serial port is not open");
      try {
        const writer = this.port.writable.getWriter();
        try {
          await writer.write(bytes);
        } finally {
          writer.releaseLock();
        }
      } catch (err: any) {
        this.emitLog(`Write err: ${err.message}`, "in");
        console.warn("[WebSerial] write error:", err);
        throw err;
      }
    });
    this.writeMutex = write.catch(() => {});

    return write;
  }

  /**
   * Send a command line and wait for its 'ok' / 'error'.
   *
   * The timeout is not simply "this long since the line was sent". GRBL withholds an `ok`
   * while its planner is full, until the oldest queued block finishes, so a healthy job can
   * wait longer than any fixed number on one slow move. When the clock runs out the engine
   * asks whether the controller has reported itself busy (Run, Jog, Home, Hold, Door, Tool)
   * since this attempt began: if so the reply is merely late and the clock is re-armed. It
   * gives up only on silence, or on a controller that is idle yet still owes a reply.
   */
  public async sendCommand(cmd: string, timeoutMs = this.commandTimeoutMs): Promise<string> {
    const trimmed = cmd.trim();
    if (!trimmed) return "ok";

    // After a soft reset, wait for the banner: a reply before it answers a line sent before
    // the reset. A second reset while waiting means the operator stopped again: send nothing.
    while (this.resync) {
      const resetsBefore = this.resetCount;
      await this.resync;
      if (this.resetCount !== resetsBefore) {
        throw new CommandCancelledError(`Command cancelled (controller reset): "${trimmed}"`);
      }
    }
    if (this.outOfStep !== null) throw new ControllerOutOfStepError(this.outOfStep);

    this.emitLog(trimmed, "out");

    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;

      const waiting: PendingCommand = {
        command: trimmed,
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };

      const arm = () => {
        const seen = this.statusSequence;
        timer = setTimeout(() => {
          if (this.statusSequence !== seen && BUSY_STATES.has(this.lastStatus.state)) {
            arm();
            return;
          }
          this.removePending(waiting);
          // Its reply may still come, and would answer the next command: stop sending lines.
          this.outOfStep = trimmed;
          reject(new Error(`Command timed out: "${trimmed}"`));
        }, timeoutMs);
      };
      arm();

      this.pendingResponses.push(waiting);
      this.writeRaw(`${trimmed}\n`).catch((err) => {
        this.removePending(waiting);
        waiting.reject(err);
      });
    });
  }

  private removePending(waiting: PendingCommand): void {
    const idx = this.pendingResponses.indexOf(waiting);
    if (idx !== -1) this.pendingResponses.splice(idx, 1);
  }

  /**
   * Fail every command still waiting for a reply with a {@link CommandCancelledError}.
   *
   * Called wherever the controller is known to have dropped its input — a soft
   * reset, a closed port. Those commands will never be answered, and a waiter left
   * in the queue takes the reply meant for the next command.
   */
  private flushPending(reason: string): void {
    for (const waiting of this.pendingResponses.splice(0)) {
      waiting.reject(
        new CommandCancelledError(`Command cancelled (${reason}): "${waiting.command}"`),
      );
    }
  }

  // --- Real-Time Single-Byte Action Commands ---

  /** Soft reset (Ctrl+X / 0x18) — aborts motions and resets alarms/queue. */
  public async reset(): Promise<void> {
    await this.softReset("");
  }

  /**
   * Write `prefix` then the soft-reset byte, and put the link back in step. The controller
   * discards its input on a reset, so a line it had received but not yet answered never will
   * be: cancel those waiters now, before the byte is even written, rather than leave them to
   * time out 30 s later or to take the reply meant for whatever is sent next. A reply already
   * on the wire can still arrive, so line commands wait for the banner that ends the reset.
   */
  private async softReset(prefix: string): Promise<void> {
    this.flushPending("controller reset");
    this.outOfStep = null;
    this.startResync();
    await this.writeRaw(`${prefix}\x18`);
  }

  private startResync(): void {
    this.finishResync(); // a command waiting on the previous reset sees the count change
    this.resetCount++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = new Promise<void>((resolve) => {
      this.endResync = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    timer = setTimeout(() => this.finishResync(), this.resetWaitMs);
    this.resync = done;
  }

  private finishResync(): void {
    const end = this.endResync;
    this.resync = null;
    this.endResync = null;
    end?.();
  }

  /** Feed Hold / Pause ('!') — immediately decelerates to a stop. */
  public async feedHold(): Promise<void> {
    this.isPaused = true;
    await this.writeRaw("!");
  }

  /** Cycle Start / Resume ('~') — resumes motion from a feed hold. */
  public async cycleStart(): Promise<void> {
    this.isPaused = false;
    await this.writeRaw("~");
  }

  /** Emergency Stop / Abort: immediately feed-holds, cancels active jogs, resets controller (0x18), and halts stream. */
  public async emergencyStop(): Promise<void> {
    this.markStreamAborted();
    // Hold, cancel any jog, then ONE soft reset. (It used to send a second reset after the
    // stream's own: two banners, and a command sent after the first could be wiped by the
    // second.) The write fails if the port is gone; STOP must never throw.
    try {
      await this.softReset("!\x85");
    } catch (e) {
      console.warn("[WebSerial] Error during emergency stop:", e);
    }
  }

  /** Jog cancel (0x85) — immediately halts active jogging. */
  public async cancelJog(): Promise<void> {
    await this.writeRaw("\x85");
  }

  // --- Setup & Machine Positioning Actions ---

  /** Run homing cycle ($H). */
  public async home(): Promise<string> {
    return this.sendCommand("$H", 30000);
  }

  /** Unlock alarm state ($X). */
  public async unlock(): Promise<string> {
    return this.sendCommand("$X");
  }

  /** Zero all work axes (X0 Y0 Z0). */
  public async zeroAll(): Promise<string> {
    return this.sendCommand(formatZeroCommand());
  }

  /** Zero a specific work axis. */
  public async zeroAxis(axis: "X" | "Y" | "Z" | "A"): Promise<string> {
    return this.sendCommand(formatZeroCommand(axis));
  }

  /** Jog an axis relative distance at feed rate. */
  public async jog(axis: "X" | "Y" | "Z" | "A", distance: number, feedRate: number): Promise<string> {
    const cmd = formatJogCommand(axis, distance, feedRate);
    return this.sendCommand(cmd);
  }

  /** Rapid to Work Origin (lifts to safe Z first, then moves X0 Y0). */
  public async goToWorkOrigin(safeZ = 5): Promise<void> {
    // Lift Z
    await this.sendCommand(`G90 G0 Z${safeZ}`);
    // Rapid XY
    await this.sendCommand("G0 X0 Y0");
  }

  /**
   * Touch plate Z-probe cycle:
   * 1. Probe down: `G91 G38.2 Z-<maxTravel> F<feedRate>`
   * 2. Set work Z: `G10 L20 P1 Z<plateThickness>`
   * 3. Retract: `G91 G0 Z<retract> G90`
   */
  public async probeZ(
    plateThickness: number,
    maxTravel = 25,
    feedRate = 100,
    retract = 5,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      // 1. Probe motion
      const probeRes = await this.sendCommand(
        `G91 G38.2 Z-${Math.abs(maxTravel)} F${feedRate}`,
        15000,
      );
      if (isControllerError(probeRes)) {
        return { ok: false, error: `Probe failed: ${probeRes}` };
      }

      // 2. Set coordinate offset to plate thickness
      await this.sendCommand(`G10 L20 P1 Z${plateThickness.toFixed(4)}`);

      // 3. Retract to safe clearance
      await this.sendCommand(`G91 G0 Z${Math.abs(retract)} G90`);

      return { ok: true };
    } catch (e: any) {
      // The operator reset, stopped or disconnected. Send nothing more — least of
      // all a move: this catch used to run seconds after a STOP; cancelling the
      // waiting command now makes it run the instant the operator pressed it.
      if (e instanceof CommandCancelledError) return { ok: false, error: e.message };
      // Retract attempt if error occurred
      try {
        await this.sendCommand(`G91 G0 Z${Math.abs(retract)} G90`);
      } catch {}
      return { ok: false, error: e.message || "Probe failed" };
    }
  }

  // --- Program Streaming & Tool Change Management ---

  /**
   * Stream a complete G-code program with ping-pong flow control and tool change handling.
   */
  public async streamProgram(gcode: string, opts: StreamOptions = {}): Promise<StreamProgress> {
    if (this.isStreaming) {
      throw new Error("A program is already currently streaming.");
    }

    this.isStreaming = true;
    this.isPaused = false;
    this.isToolChangePaused = false;
    this.streamAbortRequested = false;
    const session = ++this.streamSession;
    const lost = () => session !== this.streamSession;

    const rawLines = gcode.split(/\r?\n/);
    const validLines: { line: string; originalIndex: number; rawLine: string }[] = [];

    for (let i = 0; i < rawLines.length; i++) {
      const raw = rawLines[i].trim();
      if (!raw) continue;
      const stripped = stripGcodeLine(raw);
      if (!stripped) continue;

      validLines.push({ line: stripped, originalIndex: i, rawLine: raw });
    }

    const totalLines = validLines.length;
    const startTime = Date.now();
    let activeTool = 1;
    // Faults heard before the last line was sent. One since then hit the moves being waited for.
    let faultsBefore = this.faults;

    const reportProgress = (
      currentLine: number,
      status: StreamProgress["status"],
      currentGcodeLine: string,
      error?: string,
      held?: boolean,
      notice?: string,
    ): StreamProgress => {
      const elapsed = (Date.now() - startTime) / 1000;
      const pct =
        totalLines > 0 ? Math.min(100, Math.round((currentLine / totalLines) * 100)) : 100;
      const estTotal = currentLine > 0 ? (elapsed / currentLine) * totalLines : 0;
      const progress: StreamProgress = {
        currentLine,
        totalLines,
        percent: pct,
        elapsedSeconds: elapsed,
        estimatedSeconds: Math.max(0, estTotal - elapsed),
        status,
        currentGcodeLine,
        activeTool,
        error,
        ...(held === undefined ? {} : { held }),
        ...(notice === undefined ? {} : { notice }),
      };
      opts.onProgress?.(progress);
      return progress;
    };

    /** Wait for the machine to stop, saying so, and saying it when the controller goes quiet. */
    const waitForStop = (at: number, waiting: string) => {
      const say = (text: string) => reportProgress(at, "streaming", text, undefined, undefined, text);
      say(waiting);
      return this.finishQueuedMoves(session, faultsBefore, (quiet) =>
        say(
          quiet
            ? "No status received. The machine may still be moving. Waiting for Idle. Press STOP to end the job."
            : waiting,
        ),
      );
    };

    // `isStreaming` is left alone: disconnect() cleared it, and a new job may have set it since.
    const connectionLost = (at: number): StreamProgress =>
      reportProgress(
        at,
        "error",
        validLines[at]?.rawLine ?? "",
        "Connection lost. The rest of the job was not sent",
        false,
      );

    let lineIndex = 0;
    while (lineIndex < totalLines) {
      if (lost()) return connectionLost(lineIndex);
      if (this.streamAbortRequested) {
        this.isStreaming = false;
        return reportProgress(lineIndex, "aborted", "Job stopped by operator.");
      }

      // Handle pause / hold
      while (this.isPaused && !this.streamAbortRequested && !lost()) {
        reportProgress(lineIndex, "paused", validLines[lineIndex]?.rawLine ?? validLines[lineIndex]?.line ?? "");
        await new Promise((r) => setTimeout(r, 150));
      }

      if (lost()) return connectionLost(lineIndex);
      if (this.streamAbortRequested) {
        this.isStreaming = false;
        return reportProgress(lineIndex, "aborted", "Job stopped by operator.");
      }

      const { line, originalIndex, rawLine } = validLines[lineIndex];

      // Detect tool number changes (e.g. T2 M6 or ; *** Manual tool change to T2 ...)
      const manualToolCommentMatch = rawLine.match(/^;\s*\*\*\*\s*Manual tool change to T(\d+)/i);
      // Lexed, not matched with `\b`: there is no word boundary inside `T2M6`.
      const words = lexWords(line);
      const toolWord = words.find((w) => w.letter === "T");
      if (manualToolCommentMatch) activeTool = parseInt(manualToolCommentMatch[1], 10);
      else if (toolWord) activeTool = Math.trunc(toolWord.value);

      // Manual Tool Change Detection
      const isManualToolComment = Boolean(manualToolCommentMatch);
      const isM6 = words.some((w) => w.letter === "M" && w.value === 6);

      // With a tool changer ticked a Smoothieware program still carries this marker (it
      // has no M6); the sender then passes its M600 through and the FIRMWARE pauses.
      if (!opts.hasToolChanger && (isManualToolComment || isM6)) {
        // An `ok` means "queued", not "done": the machine may still be on its way to the
        // tool change position. Asking for the bit now would ask for a hand near it.
        // (With no port open there is no machine to wait for, as at the end of a job.)
        const end = this.isConnected()
          ? await waitForStop(lineIndex, "Waiting for the machine to stop before the tool change…")
          : "stopped";
        if (end === "lost") return connectionLost(lineIndex);
        if (end !== "stopped") {
          this.isStreaming = false;
          if (end === "aborted") return reportProgress(lineIndex, "aborted", "Job stopped by operator.");
          const what = end === "alarm" ? "Controller alarm" : "Controller restarted";
          return reportProgress(lineIndex, "error", rawLine, `${what} before the tool change`, false);
        }

        this.isToolChangePaused = true;
        const prevPos = { ...this.lastStatus.wpos };

        // Parse tool info from comment or G-code line
        // The program is ASCII, so the ⌀ the generator writes arrives as "dia " (toAsciiGcode).
        const diaMatch = rawLine.match(/(?:⌀|\bdia\b)\s*([\d.]+)\s*mm/i);
        const diameter = diaMatch ? parseFloat(diaMatch[1]) : undefined;

        opts.onToolChange?.({
          toolNumber: activeTool,
          diameter,
          lineIndex: originalIndex,
          previousPos: prevPos,
        });

        reportProgress(lineIndex, "tool_change", rawLine);

        // Wait until operator swaps tool, re-zeros/probes Z, and clicks Resume
        await new Promise<void>((resolve) => {
          this.toolChangeResolver = resolve;
        });
        if (lost()) return connectionLost(lineIndex);

        this.isToolChangePaused = false;
        this.toolChangeResolver = null;
        // One during the change (a probe that touched nothing) was the operator's to clear.
        faultsBefore = this.faults;

        // Skip the comment line or M6 since it's already manually handled
        lineIndex++;
        // The program writes a pause right after the marker (M0; M600 on Smoothieware):
        // the one the operator has just resumed from. Sending it would stop the machine
        // a second time, and an M600 would hold it until a console `resume`.
        if (lineIndex < totalLines && /^M(0{1,2}|600)\b/i.test(validLines[lineIndex].line)) lineIndex++;
        continue;
      }

      // Send G-code command line and await response
      reportProgress(lineIndex, "streaming", rawLine);

      faultsBefore = this.faults;
      try {
        const res = await this.sendCommand(line);
        // `$H` and `$X` clear an alarm, and are still in it as they start.
        if (line.startsWith("$")) faultsBefore = this.faults;
        if (isControllerError(res)) {
          this.isStreaming = false;
          const held = await this.holdAfterError();
          return reportProgress(lineIndex, "error", rawLine, `Controller ${res}`, held);
        }
      } catch (err: any) {
        if (lost()) return reportProgress(lineIndex, "error", rawLine, err.message, false);
        this.isStreaming = false;
        // STOP cancels the line it interrupted: that is the abort, not a failure.
        if (this.streamAbortRequested) {
          return reportProgress(lineIndex, "aborted", "Job stopped by operator.");
        }
        // A cancelled line means the controller was reset or the port closed under the stream:
        // nothing is left running to hold. Any other failure (a timeout, a write that failed)
        // leaves the controller with whatever it had already queued.
        // A line refused because the link is out of step was never sent: the hold, if one was
        // due, went out with the timeout that put it there.
        const nothingToHold =
          err instanceof CommandCancelledError || err instanceof ControllerOutOfStepError;
        const held = nothingToHold ? false : await this.holdAfterError();
        return reportProgress(lineIndex, "error", rawLine, err.message, held);
      }

      lineIndex++;
    }

    // Every line has been answered, but an `ok` means "queued", not "cut": the controller
    // still has a planner's worth of moves to run. Measured on a grblHAL simulator, the job
    // was reported complete with the machine moving for another 4.5 s; on a real job those
    // last moves can take minutes, and "Job completed!" invites the operator to reach in.
    if (lost()) return connectionLost(totalLines - 1);
    if (this.isConnected()) {
      const lastLine = validLines[totalLines - 1]?.rawLine ?? "";
      const end = await waitForStop(totalLines, "Waiting for the machine to finish its last moves…");
      if (end !== "stopped") {
        if (end !== "lost") this.isStreaming = false;
        if (end === "aborted") return reportProgress(totalLines, "aborted", "Job stopped by operator.");
        const why =
          end === "alarm"
            ? "Controller alarm while the machine finished its last moves"
            : end === "restart"
              ? "Controller restarted while the machine finished its last moves"
              : "Connection lost while the machine finished its last moves";
        return reportProgress(totalLines - 1, "error", lastLine, why, false);
      }
    }

    this.isStreaming = false;
    return reportProgress(totalLines, "completed", "Job completed successfully.");
  }

  /**
   * Require a fresh Idle after the last acknowledgement. The reader can deliver an old
   * Idle and the move's ok in a single read, so take the baseline here before polling.
   * Silence only triggers a warning, even if the controller has never answered a poll.
   * An alarm or a restart since `faultsBefore` ends it whatever the state is by now.
   */
  private async finishQueuedMoves(
    session: number,
    faultsBefore: number,
    onQuiet: (quiet: boolean) => void,
  ): Promise<"stopped" | "alarm" | "restart" | "aborted" | "lost"> {
    let quiet = false;
    let heardAt = Date.now();
    let seen = this.statusSequence;
    this.writeRaw("?").catch(() => {});
    for (;;) {
      if (session !== this.streamSession || !this.isConnected()) return "lost";
      if (this.streamAbortRequested) return "aborted";
      if (this.faults !== faultsBefore) return this.lastFault;
      if (this.statusSequence !== seen) {
        seen = this.statusSequence;
        if (this.lastStatus.state === "Idle") return "stopped";
        heardAt = Date.now();
        if (quiet) {
          quiet = false;
          onQuiet(false);
        }
      } else if (!quiet && Date.now() - heardAt > this.drainQuietMs) {
        quiet = true;
        onQuiet(true);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * The stream is over but the controller is not. It still has a planner's worth of moves
   * queued (about 16 blocks in stock GRBL), and an `error:N` rejects only the bad line, so
   * the queued moves would keep cutting, spindle on, while the app says "Job stopped".
   * A feed hold stops the machine where it is and, unlike a reset, keeps its position, so
   * the operator decides what happens next. Returns whether the hold was sent; if the link
   * is gone there is nothing to send it to.
   */
  private async holdAfterError(): Promise<boolean> {
    try {
      await this.writeRaw("!");
      return true;
    } catch {
      return false;
    }
  }

  /** Resume from a manual tool change pause after tool swap and Z touch-off. */
  public resumeToolChange(): void {
    if (this.toolChangeResolver) {
      this.toolChangeResolver();
    }
  }

  /**
   * Abort the running program stream and reset controller. The reset also cancels
   * the line the stream is waiting on, which is what lets `streamProgram` return
   * `aborted` at once instead of sitting out that line's timeout.
   */
  public async abortStream(): Promise<void> {
    this.markStreamAborted();
    await this.reset();
  }

  private markStreamAborted(): void {
    this.streamAbortRequested = true;
    this.isPaused = false;
    if (this.toolChangeResolver) {
      this.toolChangeResolver();
    }
  }
}

/** Global singleton instance for the app lifecycle. */
export const serialEngine = new WebSerialEngine();
