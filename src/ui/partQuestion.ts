/**
 * "Did it come out right?", asked about the last exported part on a later visit.
 * When it is asked is core/partQuestion.ts; this is the card and what it sends.
 *
 * A card in a corner, not a dialog: it takes no focus, blocks nothing and can be
 * left alone. It sits on the start screen while that is up, because that is a native
 * modal and nothing outside it can be seen or clicked, and in the bottom-left corner
 * of the drawing otherwise, clear of the side panels.
 *
 * The answer goes out with the usage analytics, so with those off there is no
 * question: one whose answer goes nowhere would be a lie. See public/privacy.html.
 */
import { analyticsRunning, track } from "../analytics";
import {
  type LastPart,
  type PartAnswer,
  partQuestionAnswered,
  partQuestionShown,
  partToAskAbout,
} from "../core/partQuestion";
import { onLocaleChange, t } from "../i18n";
import { isModalOpen } from "./modal";
import { formatRelativeTime } from "./welcomeScreen";

const START_SCREEN = "dialog.welcome-backdrop";
/** How long the thank-you stays. */
const THANKS_MS = 4000;
/** A project name can be any length; the title has two lines. */
const NAME_LENGTH = 40;

/** What can have gone wrong, as sent and as shown. */
const PROBLEMS = [
  ["size", "partQuestion.problemSize"],
  ["depth", "partQuestion.problemDepth"],
  ["finish", "partQuestion.problemFinish"],
  ["place", "partQuestion.problemPlace"],
  ["loose", "partQuestion.problemLoose"],
  ["machine", "partQuestion.problemMachine"],
] as const;

let card: HTMLElement | null = null;

/**
 * Ask when it is time, now and whenever the person comes back to the window. Call
 * once analytics has started. Returns a function that stops.
 */
export function startPartQuestion(): () => void {
  const back = () => {
    if (document.visibilityState !== "hidden") askIfDue();
  };
  askIfDue();
  // Both: a browser tab becomes visible, a desktop window mostly just gets the focus back.
  document.addEventListener("visibilitychange", back);
  window.addEventListener("focus", back);
  return () => {
    document.removeEventListener("visibilitychange", back);
    window.removeEventListener("focus", back);
  };
}

function askIfDue(): void {
  if (card?.isConnected || !analyticsRunning()) return;
  // Not beside a dialog someone is filling in. The start screen is the exception: it is
  // where a visit begins.
  if (isModalOpen() && !document.querySelector(START_SCREEN)) return;
  const part = partToAskAbout();
  if (part && partQuestionShown(part)) show(part);
}

function show(part: LastPart): void {
  const facts = {
    ...part.facts,
    hours_since_export: Math.round((Date.now() - part.at) / 3_600_000),
  };
  const box = document.createElement("div");
  box.className = "part-question";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-labelledby", "part-question-title");
  card = box;

  const place = () => {
    const host =
      document.querySelector(START_SCREEN) ?? document.getElementById("canvas-host") ?? document.body;
    if (box.parentElement !== host) host.appendChild(box);
  };
  // The start screen comes and goes as a child of <body>, and would take the card with it.
  const moves = new MutationObserver(place);
  const close = () => {
    moves.disconnect();
    stopLocale();
    box.remove();
    if (card === box) card = null;
  };

  const answer = (given: PartAnswer) => {
    partQuestionAnswered(part, given);
    if (given === "closed") track("part_question_closed", facts);
    else track("part_result", { result: given, ...facts });
  };

  const title = (text: string): HTMLElement => {
    const h = document.createElement("div");
    // `ph-no-capture`: the title holds the project's name, which is not ours to collect.
    h.className = "part-question-title ph-no-capture";
    h.id = "part-question-title";
    h.textContent = text;
    return h;
  };

  /** Fill the card. Every step has the ✕; what it does depends on whether there is an answer yet. */
  const fill = (onClose: () => void, ...content: HTMLElement[]) => {
    const x = button("part-question-close", "✕", onClose);
    x.setAttribute("aria-label", t("common.close"));
    box.replaceChildren(x, ...content);
  };

  const ask = () => {
    const name = part.name && part.name.length > NAME_LENGTH ? `${part.name.slice(0, NAME_LENGTH - 1)}…` : part.name;
    const when = line(t("partQuestion.lastExport", { when: formatRelativeTime(part.at) }));
    const buttons = document.createElement("div");
    buttons.className = "part-question-buttons";
    buttons.append(
      button("btn", t("partQuestion.yes"), () => {
        answer("right");
        thank(t("partQuestion.thanksRight"));
      }),
      button("btn", t("partQuestion.notQuite"), () => {
        answer("wrong");
        stopLocale();
        askWhatWentWrong();
      }),
      button("btn", t("partQuestion.notCut"), () => {
        answer("not_cut");
        thank(t("partQuestion.thanksNotCut"));
      }),
    );
    fill(
      () => {
        answer("closed");
        close();
      },
      title(name ? t("partQuestion.title", { name }) : t("partQuestion.titleNoName")),
      when,
      buttons,
    );
  };

  const askWhatWentWrong = () => {
    const form = document.createElement("form");
    form.className = "part-question-form";
    const boxes = PROBLEMS.map(([value, label]) => {
      const row = document.createElement("label");
      row.className = "part-question-check";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = value;
      row.append(check, t(label));
      form.appendChild(row);
      return check;
    });

    const more = document.createElement("textarea");
    more.rows = 2;
    more.maxLength = 2000;
    more.placeholder = t("partQuestion.more");
    more.setAttribute("aria-label", t("partQuestion.more"));
    const email = document.createElement("input");
    email.type = "email";
    email.autocomplete = "email";
    email.placeholder = t("partQuestion.email");
    email.setAttribute("aria-label", t("partQuestion.email"));

    const foot = document.createElement("div");
    foot.className = "part-question-foot";
    const send = button("btn tp-apply-btn", t("partQuestion.send"), () => {});
    send.type = "submit";
    foot.append(line(t("partQuestion.notSent")), send);
    form.append(more, email, foot);

    // An empty answer says no more than "Not quite" already did.
    const sync = () => {
      send.disabled = !boxes.some((b) => b.checked) && !more.value.trim() && !email.value.trim();
    };
    form.addEventListener("input", sync);
    sync();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      track("part_problem", {
        problems: boxes.filter((b) => b.checked).map((b) => b.value),
        ...(more.value.trim() ? { detail: more.value.trim() } : {}),
        ...(email.value.trim() ? { reply_to: email.value.trim() } : {}),
        ...facts,
      });
      thank(t("partQuestion.thanksWrong"));
    });
    fill(close, title(t("partQuestion.whatWrong")), form);
    boxes[0].focus();
  };

  const thank = (text: string) => {
    stopLocale();
    fill(close, title(text));
    setTimeout(close, THANKS_MS);
  };

  // The language can be changed on the start screen, beside the card.
  const stopLocale = onLocaleChange(ask);
  ask();
  place();
  moves.observe(document.body, { childList: true });
  track("part_question_shown", facts);
}

function button(className: string, label: string, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = label;
  b.addEventListener("click", run);
  return b;
}

function line(text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "part-question-line";
  el.textContent = text;
  return el;
}
