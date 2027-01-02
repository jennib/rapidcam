/**
 * "Did it come out right?": when to ask.
 *
 * A program that leaves the app is the last thing RapidCAM sees of a part. Whether
 * the part was any good is known an hour or a week later, at the machine, so the
 * question waits for a later visit. This file keeps what it needs for that, in this
 * browser only, and decides; ui/partQuestion.ts shows the question and sends the
 * answer.
 *
 * It is a favour asked of someone who is there to work, so the limits are the point:
 * one part at a time, never while the part may still be on the machine, a long pause
 * after an answer, a longer one after it is closed, and someone who never answers
 * stops being asked. Driven by test/partQuestion.test.ts.
 */
import { StorageKeys } from "./storageKeys";

/** What is sent along with an answer: what kind of job it was. Never its name, or the drawing. */
export interface PartFacts {
  /** The kinds of toolpath in the program, each once. */
  operations: string[];
  operation_count: number;
  /** Mill, laser, rotary, tufting. */
  machine: string;
  /** The controller the program was written for. */
  post?: string;
  two_sided?: true;
  /** "file", or the sender it went to. */
  to: string;
  /** The version that made the program, which is not always the one that asks. */
  app_version: string;
}

export interface LastPart {
  /** The project's name, to ask about it by name. Stays in this browser. */
  name: string | null;
  /** When the program left, ms since 1970. */
  at: number;
  facts: PartFacts;
}

export type PartAnswer = "right" | "wrong" | "not_cut" | "closed";

interface State {
  part?: LastPart;
  /** Not before this time, whatever was exported since. */
  quietUntil?: number;
  /** Times it was shown since the last answer. */
  shown?: number;
  /** "Not cut yet" answers in a row. */
  notCut?: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** People come back the same day as often as the next; "Not cut yet" covers the early ones. */
export const ASK_AFTER_MS = HOUR;
/** Past this nobody remembers which part it was. */
export const FORGET_AFTER_MS = 60 * DAY;
export const QUIET_AFTER_ANSWER_MS = 14 * DAY;
export const QUIET_AFTER_CLOSE_MS = 60 * DAY;
/** The first "Not cut yet". A second in a row is someone trying things out: as after an answer. */
export const QUIET_AFTER_NOT_CUT_MS = DAY;
/** Shown this often with no answer at all counts as closed. */
export const MAX_IGNORED = 3;

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function read(): State {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(StorageKeys.partQuestion) ?? "{}");
    if (typeof raw !== "object" || raw === null) return {};
    const s = raw as State;
    const part = s.part;
    const whole =
      typeof part === "object" && part !== null && isNumber(part.at) && typeof part.facts === "object" && part.facts !== null;
    return {
      ...(whole ? { part: { ...part, name: typeof part.name === "string" ? part.name : null } } : {}),
      ...(isNumber(s.quietUntil) ? { quietUntil: s.quietUntil } : {}),
      shown: isNumber(s.shown) ? s.shown : 0,
      notCut: isNumber(s.notCut) ? s.notCut : 0,
    };
  } catch {
    return {};
  }
}

function write(state: State): void {
  try {
    localStorage.setItem(StorageKeys.partQuestion, JSON.stringify(state));
  } catch {
    /* storage full or disabled: nothing is asked, which is the right way to fail */
  }
}

/** A program left the app. The latest one is the one asked about. */
export function rememberPart(name: string | null, facts: PartFacts, now = Date.now()): void {
  write({ ...read(), part: { name, at: now, facts } });
}

/** The part to ask about now, or null. Changes nothing; see {@link partQuestionShown}. */
export function partToAskAbout(now = Date.now()): LastPart | null {
  const { part, quietUntil = 0 } = read();
  if (!part || now < quietUntil) return null;
  const age = now - part.at;
  return age >= ASK_AFTER_MS && age <= FORGET_AFTER_MS ? part : null;
}

/** The question went up. False when it was ignored too often: then it must not be shown. */
export function partQuestionShown(part: LastPart, now = Date.now()): boolean {
  const state = read();
  const shown = (state.shown ?? 0) + 1;
  if (shown > MAX_IGNORED) {
    partQuestionAnswered(part, "closed", now);
    return false;
  }
  write({ ...state, shown });
  return true;
}

export function partQuestionAnswered(part: LastPart, answer: PartAnswer, now = Date.now()): void {
  const state = read();
  if (answer === "not_cut") {
    const notCut = (state.notCut ?? 0) + 1;
    const quiet = notCut > 1 ? QUIET_AFTER_ANSWER_MS : QUIET_AFTER_NOT_CUT_MS;
    write({ ...state, shown: 0, notCut, quietUntil: now + quiet });
    return;
  }
  // Another program may have left while the question was up. That one is still to be asked about.
  const newer = state.part && state.part.at !== part.at ? { part: state.part } : {};
  write({ ...newer, quietUntil: now + (answer === "closed" ? QUIET_AFTER_CLOSE_MS : QUIET_AFTER_ANSWER_MS) });
}
