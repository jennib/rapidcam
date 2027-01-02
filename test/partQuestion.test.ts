// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import {
  ASK_AFTER_MS,
  FORGET_AFTER_MS,
  MAX_IGNORED,
  type PartFacts,
  partQuestionAnswered,
  partQuestionShown,
  partToAskAbout,
  QUIET_AFTER_ANSWER_MS,
  QUIET_AFTER_CLOSE_MS,
  QUIET_AFTER_NOT_CUT_MS,
  rememberPart,
} from "../src/core/partQuestion";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * When "Did it come out right?" is asked (core/partQuestion.ts). Its limits are what
 * keeps it from being a nuisance, so each one is driven here.
 */

const T0 = Date.UTC(2027, 0, 2, 12);
const FACTS: PartFacts = {
  operations: ["pocket"],
  operation_count: 1,
  machine: "mill",
  to: "file",
  app_version: "3.5.0",
};
const due = (now: number) => partToAskAbout(now)?.name ?? null;

beforeEach(() => localStorage.clear());

test("nothing was exported: nothing to ask", () => {
  expect(partToAskAbout(T0)).toBeNull();
});

test("asked an hour after the export, not before, and not after two months", () => {
  rememberPart("Sign", FACTS, T0);
  expect(due(T0)).toBeNull();
  expect(due(T0 + ASK_AFTER_MS - 1)).toBeNull();
  expect(due(T0 + ASK_AFTER_MS)).toBe("Sign");
  expect(due(T0 + FORGET_AFTER_MS)).toBe("Sign");
  expect(due(T0 + FORGET_AFTER_MS + 1)).toBeNull();
});

test("the last export is the one asked about, an hour after it", () => {
  rememberPart("Sign", FACTS, T0);
  rememberPart("Box", FACTS, T0 + ASK_AFTER_MS);
  expect(due(T0 + ASK_AFTER_MS)).toBeNull();
  expect(due(T0 + 2 * ASK_AFTER_MS)).toBe("Box");
});

describe("after an answer", () => {
  const asked = (answer: "right" | "wrong" | "not_cut" | "closed", at = T0 + ASK_AFTER_MS) => {
    const part = partToAskAbout(at)!;
    expect(partQuestionShown(part, at)).toBe(true);
    partQuestionAnswered(part, answer, at);
    return at;
  };

  test.each([
    ["right", QUIET_AFTER_ANSWER_MS],
    ["wrong", QUIET_AFTER_ANSWER_MS],
    ["closed", QUIET_AFTER_CLOSE_MS],
  ] as const)("%s: that part is done with, and a new one waits its turn", (answer, quiet) => {
    rememberPart("Sign", FACTS, T0);
    const at = asked(answer);
    expect(due(at + quiet), "the same part again").toBeNull();
    rememberPart("Box", FACTS, at + quiet - 2 * ASK_AFTER_MS);
    expect(due(at + quiet - 1)).toBeNull();
    expect(due(at + quiet)).toBe("Box");
  });

  test("closing it buys a longer rest than answering it", () => {
    expect(QUIET_AFTER_CLOSE_MS).toBeGreaterThan(QUIET_AFTER_ANSWER_MS);
  });

  test("not cut yet: the same part the next day, then a rest like any answer", () => {
    rememberPart("Sign", FACTS, T0);
    const first = asked("not_cut");
    expect(due(first + QUIET_AFTER_NOT_CUT_MS - 1)).toBeNull();
    expect(due(first + QUIET_AFTER_NOT_CUT_MS)).toBe("Sign");
    const second = asked("not_cut", first + QUIET_AFTER_NOT_CUT_MS);
    expect(due(second + QUIET_AFTER_ANSWER_MS - 1)).toBeNull();
    expect(due(second + QUIET_AFTER_ANSWER_MS)).toBe("Sign");
  });

  test("a program that left while the question was up is not lost with the answer", () => {
    rememberPart("Sign", FACTS, T0);
    const at = T0 + ASK_AFTER_MS;
    const part = partToAskAbout(at)!;
    partQuestionShown(part, at);
    rememberPart("Box", FACTS, at + 1);
    partQuestionAnswered(part, "right", at + 2);
    expect(due(at + 2 + QUIET_AFTER_ANSWER_MS)).toBe("Box");
  });
});

test("someone who never answers stops being asked, however much they export", () => {
  let now = T0;
  for (let visit = 0; visit < MAX_IGNORED; visit++) {
    rememberPart(`Part ${visit}`, FACTS, now);
    now += ASK_AFTER_MS;
    expect(partQuestionShown(partToAskAbout(now)!, now)).toBe(true);
  }
  rememberPart("One more", FACTS, now);
  now += ASK_AFTER_MS;
  expect(partQuestionShown(partToAskAbout(now)!, now)).toBe(false);
  rememberPart("And another", FACTS, now + QUIET_AFTER_CLOSE_MS - 2 * ASK_AFTER_MS);
  expect(due(now + QUIET_AFTER_CLOSE_MS - 1)).toBeNull();
  expect(due(now + QUIET_AFTER_CLOSE_MS)).toBe("And another");
});

test.each(["", "nonsense", "null", "[]", '{"part":5}', '{"part":{"at":"x","facts":{}}}', '{"part":{"at":1}}'])(
  "a stored value of %j asks nothing and does not get in the way of the next export",
  (raw) => {
    localStorage.setItem(StorageKeys.partQuestion, raw);
    expect(partToAskAbout(T0)).toBeNull();
    rememberPart("Sign", FACTS, T0);
    expect(due(T0 + ASK_AFTER_MS)).toBe("Sign");
  },
);
