/**
 * A plugin post's dialect, and the translator that rewrites a GRBL program in it.
 *
 * A post plugin (plugin API 2, docs/plugins.md "Post-processors") never generates
 * a program. RapidCAM generates the GRBL program exactly as it always does — the
 * backplot, the 3D preview and the pre-flight all read that one — and this module
 * then reads it back line by line ({@link readGrblProgram}) into events, and
 * prints the events again in the plugin's dialect ({@link formatProgram}):
 * its number format, comment style, line numbers, and its own lines for the
 * tool change, spindle, coolant, pause and program end.
 *
 * A post may also bring hooks: functions that print an event themselves. They run
 * in the plugin's sandbox worker (runtime/worker.ts calls {@link formatProgram}
 * there with them); a post without hooks is translated here, as data, wherever
 * the program is made — the app, the G-code worker, the CLI.
 *
 * Whatever comes out is checked against the GRBL program it came from, move by
 * move, by `cam/postCheck.ts` before it can be exported. The translator is not
 * trusted to be right; it is trusted to be checkable.
 *
 * Deliberately free of the generator and the document: the sandbox worker bundles
 * this file, and the controllers table imports nothing heavier than it.
 */

import { lexWords } from "../gcodeWords";

/** The lines a post can replace, by name. */
export const POST_BLOCKS = [
  "prologue",
  "programStart",
  "toolChange",
  "pause",
  "spindleOn",
  "spindleSpeed",
  "spindleStop",
  "coolantMist",
  "coolantFlood",
  "coolantOff",
  "programEnd",
  "epilogue",
] as const;
export type PostBlock = (typeof POST_BLOCKS)[number];

/** The functions a post may bring, by name. Each prints one kind of event. */
export const POST_HOOKS = [
  "rapid",
  "feed",
  "arc",
  "dwell",
  "programStart",
  "toolChange",
  "pause",
  "spindleOn",
  "spindleSpeed",
  "spindleStop",
  "coolant",
  "comment",
  "programEnd",
] as const;
export type PostHook = (typeof POST_HOOKS)[number];

/** File extensions a post may save as. */
export const POST_EXTENSIONS = ["nc", "tap", "ngc", "cnc", "gcode", "txt"] as const;

export interface PostDialect {
  /** Saved file extension, without the dot. */
  extension: (typeof POST_EXTENSIONS)[number];
  /** Digits after the decimal point, 3–5. Never fewer than the GRBL program's 3. */
  decimals: number;
  /** `X1.5000` rather than `X1.5`. */
  trailingZeros: boolean;
  /** `X0.5` rather than `X.5`. */
  leadingZero: boolean;
  /** A space between words (`G1 X1`) or none (`G1X1`). */
  wordSpacing: boolean;
  comments: "semicolon" | "parentheses" | "none";
  /** `N10`, `N20`… on every line that carries a word; null for none. */
  lineNumbers: { start: number; step: number } | null;
  /** Leave out a G0/G1/G2/G3 that repeats the motion mode already in force. */
  modalMotion: boolean;
  /** The controller acts on `T<n> M6`. False posts every tool change as a manual one. */
  toolChanger: boolean;
  /** Replacement lines, by block. A block left out keeps GRBL's line. */
  blocks: Partial<Record<PostBlock, string[]>>;
}

/** What each block's lines may say: its placeholders, and the words allowed in it. */
const BLOCK_PLACEHOLDERS: Record<PostBlock, readonly string[]> = {
  prologue: [],
  programStart: [],
  toolChange: ["T"],
  pause: ["T"],
  spindleOn: ["S"],
  spindleSpeed: ["S"],
  spindleStop: [],
  coolantMist: [],
  coolantFlood: [],
  coolantOff: [],
  programEnd: [],
  epilogue: [],
};

/**
 * The words a post's own lines may contain. Nothing that moves the machine (G0–G3,
 * G28, G30, G53, an axis word), shifts where it thinks it is (G43, G92, a work
 * offset other than G54) or changes what a number means (G20, G91, G90.1, G93).
 * `G91.1` is allowed because it SETS the meaning the GRBL program uses: arc I/J
 * relative to the start point. `cam/postCheck.ts` holds the program to the same list.
 */
export const POST_ALLOWED_G = ["4", "17", "21", "40", "49", "54", "80", "90", "91.1", "94"];
export const POST_ALLOWED_M = ["0", "1", "2", "3", "5", "6", "7", "8", "9", "30"];
/** Address letters a post's own line may use besides G and M. P only with G4. */
const POST_ALLOWED_LETTERS = new Set(["G", "M", "T", "S", "P", "N"]);

const MAX_BLOCK_LINES = 20;
const MAX_LINE = 200;

export class PostDialectError extends Error {}
const fail = (msg: string): never => {
  throw new PostDialectError(msg);
};

/** Printable ASCII, the only text a controller is guaranteed to read. */
export const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/** Cut comments in either syntax out of a line; what is left is words. */
function codePart(line: string): string {
  return line.replace(/\([^)]*\)/g, " ").split(";")[0];
}

/** Check one of a post's own lines; `where` names it in the message. */
function checkTemplateLine(line: string, block: PostBlock, where: string): void {
  if (line.length > MAX_LINE) fail(`${where} is longer than ${MAX_LINE} characters`);
  if (!PRINTABLE_ASCII.test(line)) fail(`${where} has a character that is not plain ASCII`);
  const allowed = BLOCK_PLACEHOLDERS[block];
  for (const m of line.matchAll(/\[([A-Z_]+)\]/g)) {
    if (!allowed.includes(m[1])) {
      fail(
        `${where} uses [${m[1]}], which ${block} does not have` +
          (allowed.length ? ` (it has ${allowed.map((p) => `[${p}]`).join(" ")})` : ""),
      );
    }
  }
  // Placeholders stand for numbers; check the words with one in each.
  const code = codePart(line.replace(/\[[A-Z_]+\]/g, "1"));
  if (/[^A-Za-z0-9.\-\s%]/.test(code)) fail(`${where} has a character a controller would not read: "${line}"`);
  const words = lexWords(code);
  for (const w of words) {
    if (!POST_ALLOWED_LETTERS.has(w.letter)) {
      fail(`${where} has the word ${w.letter}: a post's own lines may not move the machine or set a feed`);
    }
    const v = gNumber(w.value);
    if (w.letter === "G" && !POST_ALLOWED_G.includes(v)) {
      fail(`${where} has G${v}, which a post's own lines may not use`);
    }
    if (w.letter === "M" && !POST_ALLOWED_M.includes(v)) {
      fail(`${where} has M${v}, which a post's own lines may not use`);
    }
  }
  if (words.some((w) => w.letter === "P") && !words.some((w) => w.letter === "G" && w.value === 4)) {
    fail(`${where} has a P word without G4: P is only a dwell's time`);
  }
}

/** A G or M number as written: `91.1`, `4`, `0`. */
export function gNumber(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10);
}

const bool = (v: unknown, what: string, def: boolean): boolean => {
  if (v === undefined) return def;
  if (typeof v !== "boolean") fail(`${what} must be true or false`);
  return v as boolean;
};

const intIn = (v: unknown, what: string, lo: number, hi: number, def: number): number => {
  if (v === undefined) return def;
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) {
    fail(`${what} must be a whole number from ${lo} to ${hi}`);
  }
  return v as number;
};

/**
 * Check the data half of a post (everything but its hooks) and fill in the
 * defaults. `where` names the post in messages: `post "mach3"`.
 */
export function checkDialect(raw: Record<string, unknown>, where: string): PostDialect {
  const extension = raw.extension ?? "nc";
  if (typeof extension !== "string" || !(POST_EXTENSIONS as readonly string[]).includes(extension)) {
    fail(`${where}: extension must be one of ${POST_EXTENSIONS.join(", ")}`);
  }
  const comments = raw.comments ?? "semicolon";
  if (comments !== "semicolon" && comments !== "parentheses" && comments !== "none") {
    fail(`${where}: comments must be "semicolon", "parentheses" or "none"`);
  }
  let lineNumbers: PostDialect["lineNumbers"] = null;
  if (raw.lineNumbers !== undefined && raw.lineNumbers !== false && raw.lineNumbers !== null) {
    if (typeof raw.lineNumbers !== "object") fail(`${where}: lineNumbers must be { start, step } or false`);
    const ln = raw.lineNumbers as Record<string, unknown>;
    lineNumbers = {
      start: intIn(ln.start, `${where}: lineNumbers.start`, 0, 99999, 10),
      step: intIn(ln.step, `${where}: lineNumbers.step`, 1, 1000, 10),
    };
  }
  const blocks: PostDialect["blocks"] = {};
  if (raw.blocks !== undefined) {
    if (typeof raw.blocks !== "object" || raw.blocks === null || Array.isArray(raw.blocks)) {
      fail(`${where}: blocks must be an object`);
    }
    for (const [name, lines] of Object.entries(raw.blocks as Record<string, unknown>)) {
      if (!(POST_BLOCKS as readonly string[]).includes(name)) {
        fail(`${where}: there is no block "${name}"; blocks are ${POST_BLOCKS.join(", ")}`);
      }
      const list = typeof lines === "string" ? [lines] : lines;
      if (!Array.isArray(list) || list.some((l) => typeof l !== "string")) {
        fail(`${where}: block ${name} must be a line or a list of lines`);
      }
      if ((list as string[]).length > MAX_BLOCK_LINES) {
        fail(`${where}: block ${name} has more than ${MAX_BLOCK_LINES} lines`);
      }
      (list as string[]).forEach((l, i) => {
        checkTemplateLine(l, name as PostBlock, `${where}: block ${name} line ${i + 1}`);
      });
      blocks[name as PostBlock] = [...(list as string[])];
    }
  }
  if (blocks.programEnd && !blocks.programEnd.some((l) => /\bM(30|2)\b/i.test(codePart(l)))) {
    fail(`${where}: block programEnd must end the program with M30 or M2`);
  }
  if (blocks.spindleStop && !blocks.spindleStop.some((l) => /\bM5\b/i.test(codePart(l)))) {
    fail(`${where}: block spindleStop must stop the spindle with M5`);
  }
  return {
    extension: extension as PostDialect["extension"],
    decimals: intIn(raw.decimals, `${where}: decimals`, 3, 5, 3),
    trailingZeros: bool(raw.trailingZeros, `${where}: trailingZeros`, false),
    leadingZero: bool(raw.leadingZero, `${where}: leadingZero`, true),
    wordSpacing: bool(raw.wordSpacing, `${where}: wordSpacing`, true),
    comments: comments as PostDialect["comments"],
    lineNumbers,
    modalMotion: bool(raw.modalMotion, `${where}: modalMotion`, false),
    toolChanger: bool(raw.toolChanger, `${where}: toolChanger`, true),
    blocks,
  };
}

// --- reading the GRBL program ------------------------------------------------

/** One thing the GRBL program says, as a post prints it. */
export type PostEvent =
  | { kind: "comment"; text: string }
  | { kind: "blank" }
  /** A line passed on exactly as written: the person's custom start/end lines, or one this reader does not know. */
  | { kind: "raw"; line: string }
  /** The setup block: `G21` `G90` `G17`. */
  | { kind: "programStart" }
  | {
      kind: "move";
      g: 0 | 1 | 2 | 3;
      x?: number;
      y?: number;
      z?: number;
      i?: number;
      j?: number;
      f?: number;
      comment?: string;
    }
  | { kind: "dwell"; p: number; comment?: string }
  | { kind: "toolChange"; t: number; comment?: string }
  | { kind: "pause"; t: number | null; comment?: string }
  | { kind: "spindleOn"; s: number; comment?: string }
  | { kind: "spindleSpeed"; s: number; comment?: string }
  | { kind: "spindleStop"; comment?: string }
  | { kind: "coolant"; mode: "mist" | "flood" | "off"; comment?: string }
  | { kind: "programEnd"; comment?: string };

const MOVE_LETTERS = new Set(["G", "X", "Y", "Z", "I", "J", "F"]);

/** The comment a line carries after `;`, trimmed, or undefined. */
function trailingComment(line: string): string | undefined {
  const at = line.indexOf(";");
  if (at < 0) return undefined;
  const c = line.slice(at + 1).trim();
  return c === "" ? undefined : c;
}

/** The lines of a custom block as the generator writes them (see `customLines` in gcode.ts). */
function customBlockLines(block: string | undefined): string[] {
  if (!block?.trim()) return [];
  return block.replace(/\s+$/, "").split(/\r?\n/);
}

export interface ReadOptions {
  /** The Machine Settings custom start block the program was made with. */
  customStart?: string;
  /** The Machine Settings custom end block. */
  customEnd?: string;
}

/**
 * Read a program RapidCAM's GRBL post wrote into events. Every line becomes exactly
 * one event (the setup block's three lines become one), so nothing is lost: a line
 * this does not recognise is passed on as written, and the post check then reports
 * it if it carries a word the post may not use.
 */
export function readGrblProgram(gcode: string, opts: ReadOptions = {}): PostEvent[] {
  const lines = gcode.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const events: PostEvent[] = [];
  const startBlock = customBlockLines(opts.customStart);
  const endBlock = customBlockLines(opts.customEnd);
  let modal: 0 | 1 | 2 | 3 | null = null;
  let lastTool: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    // The person's own lines are theirs: passed on verbatim, never reprinted.
    const block =
      trimmed === "; --- custom start ---" ? startBlock : trimmed === "; --- custom end ---" ? endBlock : null;
    if (block) {
      events.push({ kind: "comment", text: trimmed.slice(1).trim() });
      for (let k = 0; k < block.length && i + 1 < lines.length; k++) {
        const own = lines[++i];
        events.push({ kind: "raw", line: own });
        for (const w of lexWords(own)) if (w.letter === "G" && [0, 1, 2, 3].includes(w.value)) modal = w.value as 0 | 1 | 2 | 3;
      }
      continue;
    }
    if (trimmed === "") {
      events.push({ kind: "blank" });
      continue;
    }
    const words = lexWords(line);
    const comment = trailingComment(line);
    if (words.length === 0) {
      events.push(comment !== undefined ? { kind: "comment", text: comment } : { kind: "raw", line });
      continue;
    }
    // The setup block, three lines the generator always writes together.
    if (
      /^G21\b/.test(trimmed) &&
      lines[i + 1]?.trim().startsWith("G90 ") &&
      lines[i + 2]?.trim().startsWith("G17 ") &&
      words.length === 1 &&
      lexWords(lines[i + 1]).length === 1 &&
      lexWords(lines[i + 2]).length === 1
    ) {
      events.push({ kind: "programStart" });
      i += 2;
      continue;
    }
    const letters = words.map((w) => w.letter).join(" ");
    const val = (l: string) => words.find((w) => w.letter === l)?.value;
    const gs = words.filter((w) => w.letter === "G").map((w) => w.value);
    const isMove =
      words.every((w) => MOVE_LETTERS.has(w.letter)) &&
      gs.length <= 1 &&
      (gs.length === 0 ? modal !== null : [0, 1, 2, 3].includes(gs[0])) &&
      words.some((w) => "XYZ".includes(w.letter));
    if (isMove) {
      const g = (gs.length ? gs[0] : modal) as 0 | 1 | 2 | 3;
      modal = g;
      // In the order the line wrote them, which is the order they are printed in.
      const ev: PostEvent = { kind: "move", g };
      for (const w of words) {
        if (w.letter !== "G") ev[w.letter.toLowerCase() as "x" | "y" | "z" | "i" | "j" | "f"] = w.value;
      }
      if (comment !== undefined) ev.comment = comment;
      events.push(ev);
      continue;
    }
    const withComment = <E extends PostEvent>(e: E): E =>
      comment !== undefined ? ({ ...e, comment } as E) : e;
    if (letters === "G P" && val("G") === 4) events.push(withComment({ kind: "dwell", p: val("P")! }));
    else if (letters === "M S" && val("M") === 3) events.push(withComment({ kind: "spindleOn", s: val("S")! }));
    else if (letters === "S") events.push(withComment({ kind: "spindleSpeed", s: val("S")! }));
    else if (letters === "M" && val("M") === 5) events.push(withComment({ kind: "spindleStop" }));
    else if (letters === "M" && val("M") === 7) events.push(withComment({ kind: "coolant", mode: "mist" }));
    else if (letters === "M" && val("M") === 8) events.push(withComment({ kind: "coolant", mode: "flood" }));
    else if (letters === "M" && val("M") === 9) events.push(withComment({ kind: "coolant", mode: "off" }));
    else if (letters === "T M" && val("M") === 6) {
      lastTool = val("T")!;
      events.push(withComment({ kind: "toolChange", t: lastTool }));
    } else if (letters === "M" && val("M") === 0) {
      // The manual change's marker comment, one line up, names the tool.
      const marker = /Manual tool change to T(\d+)/.exec(lines[i - 1] ?? "");
      events.push(withComment({ kind: "pause", t: marker ? Number(marker[1]) : lastTool }));
    } else if (letters === "M" && (val("M") === 30 || val("M") === 2)) events.push(withComment({ kind: "programEnd" }));
    else {
      events.push({ kind: "raw", line });
      // A line passed on can still set the motion mode a later bare `X… Y…` continues.
      for (const g of gs) if ([0, 1, 2, 3].includes(g)) modal = g as 0 | 1 | 2 | 3;
    }
  }
  return events;
}

// --- printing it in the dialect ------------------------------------------------

/** What a hook is handed besides its event. */
export interface PostOut {
  /** A number in the post's format: `out.num(1.5)` → `1.5` or `1.5000`. */
  num(v: number): string;
  /** Text as a comment in the post's style, or "" when the post writes none. */
  comment(text: string): string;
  /** The lines the post would write for this event without the hook. */
  default(): string[];
}

export type PostHookFn = (event: Readonly<Record<string, unknown>>, out: PostOut) => unknown;

export interface FormatOptions {
  /** Replaces `grbl` in the header's `Post-processor:` line. */
  postLabel?: string;
  /** Hooks by name. Present only in the sandbox worker. */
  hooks?: Partial<Record<PostHook, PostHookFn>>;
}

/** Most lines one hook may print for one event. */
export const MAX_HOOK_LINES = 50;
/** Longest line a hook may print. */
export const MAX_HOOK_LINE = 256;

export class PostHookError extends Error {}

/** A number in the dialect's format. */
export function formatNumber(v: number, d: PostDialect): string {
  let s = (Math.abs(v) < 0.5 * 10 ** -d.decimals ? 0 : v).toFixed(d.decimals);
  if (!d.trailingZeros && s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  if (!d.leadingZero) s = s.replace(/^(-?)0\./, "$1.");
  return s === "-0" ? "0" : s;
}

/** Text made safe for the dialect's comment syntax. */
function commentText(text: string, d: PostDialect): string {
  // Comments are ASCII too: the generator's are already, a person's op name may not be.
  const ascii = text.replace(/[^\x20-\x7e]/g, "?");
  if (d.comments === "parentheses") return `(${ascii.replace(/\(/g, "[").replace(/\)/g, "]")})`;
  if (d.comments === "semicolon") return `; ${ascii}`;
  return "";
}

function fill(template: string, values: Record<string, number | null>): string {
  return template.replace(/\[([A-Z_]+)\]/g, (_, k: string) => {
    const v = values[k];
    return v === null || v === undefined ? "" : String(v);
  });
}

/**
 * Print the events in the dialect. Line numbers are added last, here, to every
 * line that carries a word — hooks never print them, so they cannot repeat or skip one.
 * Throws {@link PostHookError} when a hook throws or prints something that is not lines.
 */
export function formatProgram(events: readonly PostEvent[], d: PostDialect, opts: FormatOptions = {}): string[] {
  const sp = d.wordSpacing ? " " : "";
  const num = (v: number) => formatNumber(v, d);
  const join = (...parts: string[]) => parts.filter((p) => p !== "").join(sp);
  const withComment = (code: string, c: string | undefined) => {
    if (c === undefined || d.comments === "none") return code;
    return `${code} ${commentText(c, d)}`;
  };
  const block = (name: PostBlock, values: Record<string, number | null>, fallback: string[]): string[] =>
    d.blocks[name] ? d.blocks[name]!.map((l) => fill(l, values)) : fallback;
  let modal: number | null = null;
  const out: string[] = [];

  const defaults = (e: PostEvent): string[] => {
    switch (e.kind) {
      case "comment": {
        let text = e.text;
        if (opts.postLabel && /^Post-processor: /.test(text)) text = `Post-processor: ${opts.postLabel}`;
        return d.comments === "none" ? [] : [commentText(text, d)];
      }
      case "blank":
        return [""];
      case "raw":
        return [e.line];
      case "programStart":
        return block("programStart", {}, ["G21 ; metric", "G90 ; absolute", "G17 ; XY plane"].map((l) => reComment(l, d)));
      case "move": {
        const g = d.modalMotion && modal === e.g ? "" : `G${e.g}`;
        const words = [g];
        for (const [k, v] of Object.entries(e)) {
          if (k.length === 1 && "xyzijf".includes(k)) words.push(`${k.toUpperCase()}${num(v as number)}`);
        }
        return [withComment(join(...words), e.comment)];
      }
      case "dwell":
        return [withComment(join("G4", `P${num(e.p)}`), e.comment)];
      case "toolChange":
        return block("toolChange", { T: e.t }, [withComment(join(`T${e.t}`, "M6"), e.comment)]);
      case "pause":
        return block("pause", { T: e.t }, [withComment("M0", e.comment)]);
      case "spindleOn":
        return block("spindleOn", { S: e.s }, [withComment(join("M3", `S${e.s}`), e.comment)]);
      case "spindleSpeed":
        return block("spindleSpeed", { S: e.s }, [withComment(`S${e.s}`, e.comment)]);
      case "spindleStop":
        return block("spindleStop", {}, [withComment("M5", e.comment)]);
      case "coolant": {
        const name = e.mode === "mist" ? "coolantMist" : e.mode === "flood" ? "coolantFlood" : "coolantOff";
        const m = e.mode === "mist" ? "M7" : e.mode === "flood" ? "M8" : "M9";
        return block(name, {}, [withComment(m, e.comment)]);
      }
      case "programEnd":
        return block("programEnd", {}, [withComment("M30", e.comment)]);
    }
  };

  const hookFor = (e: PostEvent): PostHook | null => {
    switch (e.kind) {
      case "move":
        return e.g === 0 ? "rapid" : e.g === 1 ? "feed" : "arc";
      case "blank":
      case "raw":
        return null;
      default:
        return e.kind;
    }
  };

  const hookOut = (e: PostEvent): PostOut => ({
    num,
    comment: (text: string) => (d.comments === "none" ? "" : commentText(String(text), d)),
    default: () => defaults(e),
  });

  /** The event as a hook sees it: plain data, `cw` for an arc, no `kind` to change. */
  const hookView = (e: PostEvent): Readonly<Record<string, unknown>> => {
    const { kind: _kind, ...rest } = e as Record<string, unknown>;
    if (e.kind === "move" && (e.g === 2 || e.g === 3)) rest.cw = e.g === 2;
    return Object.freeze(rest);
  };

  if (d.blocks.prologue) out.push(...d.blocks.prologue);
  for (const e of events) {
    const name = hookFor(e);
    const hook = name ? opts.hooks?.[name] : undefined;
    let lines: string[];
    if (hook) {
      let r: unknown;
      try {
        r = hook(hookView(e), hookOut(e));
      } catch (err) {
        // Duck-typed: a hook's Error comes from the plugin's own realm (a worker, a vm context).
        const m = typeof (err as { message?: unknown })?.message === "string" ? (err as Error).message : String(err);
        throw new PostHookError(`hook ${name} failed: ${m}`);
      }
      if (r === undefined) lines = defaults(e);
      else if (typeof r === "string") lines = [r];
      else if (Array.isArray(r) && r.every((l) => typeof l === "string")) lines = r as string[];
      else throw new PostHookError(`hook ${name} must return a line, a list of lines, or nothing`);
      if (lines.length > MAX_HOOK_LINES) throw new PostHookError(`hook ${name} printed more than ${MAX_HOOK_LINES} lines for one event`);
      const split = lines.flatMap((l) => l.split(/\r?\n/));
      const long = split.find((l) => l.length > MAX_HOOK_LINE);
      if (long !== undefined) throw new PostHookError(`hook ${name} printed a line longer than ${MAX_HOOK_LINE} characters`);
      lines = split;
    } else lines = defaults(e);
    // The motion mode in force is whatever the last printed motion word set.
    for (const l of lines) {
      for (const w of lexWords(l)) if (w.letter === "G" && [0, 1, 2, 3].includes(w.value)) modal = w.value;
    }
    out.push(...lines);
  }
  if (d.blocks.epilogue) out.push(...d.blocks.epilogue);

  if (d.lineNumbers) {
    let n = d.lineNumbers.start;
    for (let i = 0; i < out.length; i++) {
      if (out[i].trim() === "%" || lexWords(out[i]).length === 0) continue;
      out[i] = `N${n}${sp}${out[i]}`;
      n += d.lineNumbers.step;
    }
  }
  return out;
}

/** A GRBL line with its `;` comment restyled for the dialect. */
function reComment(line: string, d: PostDialect): string {
  const at = line.indexOf(";");
  if (at < 0) return line;
  const code = line.slice(0, at).trimEnd();
  const c = line.slice(at + 1).trim();
  return d.comments === "none" ? code : `${code} ${commentText(c, d)}`;
}
