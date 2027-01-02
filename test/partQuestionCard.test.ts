// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ASK_AFTER_MS, type PartFacts, partToAskAbout, rememberPart } from "../src/core/partQuestion";
import { setLocaleSetting } from "../src/i18n";

/**
 * The card that asks "Did it come out right?" (ui/partQuestion.ts): when it comes up,
 * where it sits, and exactly what each click sends. What is NOT sent matters as much:
 * public/privacy.html says the project's name stays here.
 */

const analytics = vi.hoisted(() => ({ running: true, sent: [] as [string, Record<string, unknown>][] }));
vi.mock("../src/analytics", () => ({
  analyticsRunning: () => analytics.running,
  track: (event: string, props: Record<string, unknown>) => analytics.sent.push([event, props]),
  captureError() {},
}));

const FACTS: PartFacts = {
  operations: ["pocket", "profile"],
  operation_count: 3,
  machine: "mill",
  post: "grbl",
  to: "file",
  app_version: "3.5.0",
};
const SENT = { ...FACTS, hours_since_export: 5 };

const card = () => document.querySelector<HTMLElement>(".part-question");
const title = () => card()?.querySelector(".part-question-title")?.textContent;
const click = (label: string) => {
  const b = [...card()!.querySelectorAll("button")].find((x) => x.textContent === label);
  if (!b) throw new Error(`no "${label}" on the card: ${card()!.textContent}`);
  b.click();
};
const tick = () => new Promise((r) => setTimeout(r, 0));

let stop: () => void = () => {};
async function start() {
  const { startPartQuestion } = await import("../src/ui/partQuestion");
  stop = startPartQuestion();
}
const exported = (name: string | null, hoursAgo = 5) =>
  rememberPart(name, FACTS, Date.now() - hoursAgo * 3_600_000);

beforeEach(() => {
  localStorage.clear();
  analytics.running = true;
  analytics.sent.length = 0;
  const host = document.createElement("main");
  host.id = "canvas-host";
  document.body.replaceChildren(host);
});
afterEach(() => {
  stop();
  setLocaleSetting("en");
  // Through its own ✕, which also stops what it listens to.
  card()?.querySelector<HTMLButtonElement>(".part-question-close")?.click();
  vi.useRealTimers();
});

describe("when it comes up", () => {
  test("on the next visit, naming the part", async () => {
    exported("Kitchen sign");
    await start();
    expect(title()).toBe("Did “Kitchen sign” come out right?");
    expect(card()!.textContent).toContain("5 h ago");
    expect(analytics.sent).toEqual([["part_question_shown", SENT]]);
  });

  test("a project nobody named, and a name longer than the card", async () => {
    exported(null);
    await start();
    expect(title()).toBe("Did your last part come out right?");
    card()!.querySelector<HTMLButtonElement>(".part-question-close")!.click();
    stop();
    localStorage.clear();
    exported("x".repeat(90));
    await start();
    expect(title()).toMatch(/“x{39}…”/);
  });

  test("not with nothing exported, not within the hour, not with analytics off", async () => {
    await start();
    expect(card()).toBeNull();
    stop();
    exported("Sign", 0.5);
    await start();
    expect(card()).toBeNull();
    stop();
    exported("Sign");
    analytics.running = false;
    await start();
    expect(card()).toBeNull();
    // The control: the same export, with somewhere for the answer to go.
    stop();
    analytics.running = true;
    await start();
    expect(card()).not.toBeNull();
  });

  test("coming back to a window left open asks too, once", async () => {
    await start();
    exported("Sign");
    expect(card()).toBeNull();
    window.dispatchEvent(new Event("focus"));
    expect(title()).toContain("Sign");
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.querySelectorAll(".part-question")).toHaveLength(1);
    expect(analytics.sent).toHaveLength(1);
  });

  test("not beside an open dialog; the next time back instead", async () => {
    const dialog = document.createElement("div");
    dialog.className = "tp-backdrop";
    document.body.appendChild(dialog);
    exported("Sign");
    await start();
    expect(card()).toBeNull();
    dialog.remove();
    window.dispatchEvent(new Event("focus"));
    expect(card()).not.toBeNull();
  });
});

describe("where it sits", () => {
  test("in the start screen while that is up, then in the drawing's corner, answer and all", async () => {
    const splash = document.createElement("dialog");
    splash.className = "welcome-backdrop";
    document.body.appendChild(splash);
    exported("Sign");
    await start();
    expect(card()!.parentElement).toBe(splash);
    click("Not quite");
    card()!.querySelector<HTMLInputElement>('input[value="size"]')!.checked = true;
    splash.remove();
    await tick();
    expect(card()!.parentElement!.id).toBe("canvas-host");
    expect(card()!.querySelector<HTMLInputElement>('input[value="size"]')!.checked).toBe(true);
  });

  test("closed on the start screen, it does not come back in the drawing", async () => {
    const splash = document.createElement("dialog");
    splash.className = "welcome-backdrop";
    document.body.appendChild(splash);
    exported("Sign");
    await start();
    card()!.querySelector<HTMLButtonElement>(".part-question-close")!.click();
    splash.remove();
    await tick();
    expect(card()).toBeNull();
  });

  test("it takes no focus when it comes up", async () => {
    const field = document.createElement("input");
    document.body.appendChild(field);
    field.focus();
    exported("Sign");
    await start();
    expect(card()).not.toBeNull();
    expect(document.activeElement).toBe(field);
  });
});

describe("what it sends", () => {
  const answers = () => analytics.sent.filter(([event]) => event !== "part_question_shown");

  test("Yes: one click, thanks, gone", async () => {
    exported("Sign");
    await start();
    vi.useFakeTimers();
    click("Yes");
    expect(answers()).toEqual([["part_result", { result: "right", ...SENT }]]);
    expect(title()).toContain("Thank you");
    vi.advanceTimersByTime(5000);
    expect(card()).toBeNull();
    expect(partToAskAbout()).toBeNull();
  });

  test("Not cut yet: sent, and the part is kept for another day", async () => {
    exported("Sign");
    await start();
    click("Not cut yet");
    expect(answers()).toEqual([["part_result", { result: "not_cut", ...SENT }]]);
    expect(partToAskAbout()).toBeNull();
    expect(partToAskAbout(Date.now() + 25 * ASK_AFTER_MS)?.name).toBe("Sign");
  });

  test("Not quite counts at once, and what went wrong follows when it is sent", async () => {
    exported("Sign");
    await start();
    click("Not quite");
    expect(answers()).toEqual([["part_result", { result: "wrong", ...SENT }]]);
    expect(title()).toBe("What went wrong?");
    const send = card()!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(send.disabled, "nothing to send yet").toBe(true);

    const form = card()!.querySelector("form")!;
    for (const value of ["depth", "loose"]) {
      form.querySelector<HTMLInputElement>(`input[value="${value}"]`)!.checked = true;
    }
    form.querySelector("textarea")!.value = "  The tabs broke.  ";
    form.querySelector<HTMLInputElement>('input[type="email"]')!.value = "a@example.com";
    form.dispatchEvent(new Event("input"));
    expect(send.disabled).toBe(false);
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(answers()[1]).toEqual([
      "part_problem",
      { problems: ["depth", "loose"], detail: "The tabs broke.", reply_to: "a@example.com", ...SENT },
    ]);
    expect(title()).toContain("Every answer is read");
  });

  test("text and email left empty are not sent as empty", async () => {
    exported("Sign");
    await start();
    click("Not quite");
    const form = card()!.querySelector("form")!;
    form.querySelector<HTMLInputElement>('input[value="finish"]')!.checked = true;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(answers()[1]).toEqual(["part_problem", { problems: ["finish"], ...SENT }]);
  });

  test("closing it says only that; closing it after Not quite says nothing more", async () => {
    exported("Sign");
    await start();
    card()!.querySelector<HTMLButtonElement>(".part-question-close")!.click();
    expect(answers()).toEqual([["part_question_closed", SENT]]);
    expect(card()).toBeNull();

    localStorage.clear();
    exported("Sign");
    window.dispatchEvent(new Event("focus"));
    click("Not quite");
    card()!.querySelector<HTMLButtonElement>(".part-question-close")!.click();
    expect(answers().map(([event]) => event)).toEqual(["part_question_closed", "part_result"]);
  });

  test("the project's name is never in any of it, and is marked for PostHog to leave alone", async () => {
    exported("Secret project");
    await start();
    expect(card()!.querySelector(".ph-no-capture")!.textContent).toContain("Secret project");
    click("Not quite");
    const form = card()!.querySelector("form")!;
    form.querySelector<HTMLInputElement>('input[value="size"]')!.checked = true;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(analytics.sent).toHaveLength(3);
    expect(JSON.stringify(analytics.sent)).not.toContain("Secret");
  });
});

test("a language picked on the start screen changes the question, not a half-filled answer", async () => {
  exported("Sign");
  await start();
  setLocaleSetting("fr");
  expect(title()).toBe("La pièce « Sign » est-elle bien sortie ?");
  click("Pas tout à fait");
  card()!.querySelector("textarea")!.value = "trop profond";
  setLocaleSetting("de");
  expect(card()!.querySelector("textarea")!.value).toBe("trop profond");
});
