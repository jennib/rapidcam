// @vitest-environment happy-dom
import { describe, test, expect, beforeEach, vi } from "vitest";
import { hubOrigin } from "../src/io/rcamhub";
import { closeWelcomeScreen, showWelcomeScreen } from "../src/ui/welcomeScreen";

describe("Welcome screen: link to the hub", () => {
  beforeEach(() => {
    closeWelcomeScreen();
    document.body.innerHTML = "";
  });

  function open() {
    const handlers = [vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    showWelcomeScreen(handlers[0], handlers[1], handlers[2], handlers[3], handlers[4]);
    return handlers;
  }

  test("the header carries the editor's hub pill: a real link to the hub, in a new tab", () => {
    open();
    const pills = document.querySelectorAll<HTMLAnchorElement>(".welcome-header a.hub-link");
    expect(pills.length).toBe(1);
    const pill = pills[0];
    expect(pill.getAttribute("href")).toBe(hubOrigin());
    expect(pill.target).toBe("_blank");
    // noopener: the hub must not get a handle on the editor window.
    expect(pill.rel).toContain("noopener");
    // It names where it goes, as the top bar's does.
    expect(pill.textContent).toContain("rcamhub");
    expect(pill.getAttribute("aria-label")).toBeTruthy();
    expect(pill.title).toBeTruthy();
  });

  test("it sits beside the language menu, not in the Start column", () => {
    open();
    const actions = document.querySelector(".welcome-header-actions")!;
    expect(actions.querySelector("a.hub-link")).not.toBeNull();
    expect(actions.querySelector(".welcome-lang-wrap")).not.toBeNull();
    // The Start column is the tallest thing on a populated screen at the smallest
    // window; anything added there makes it scroll (e2e/welcome-gallery).
    expect(document.querySelector(".welcome-section--start a")).toBeNull();
  });

  test("following it leaves the splash up and starts no project", () => {
    const handlers = open();
    // Stop happy-dom actually navigating; what is under test is our own handlers.
    document.addEventListener("click", (e) => e.preventDefault(), true);
    document.querySelector<HTMLAnchorElement>(".welcome-header a.hub-link")!.click();
    expect(document.querySelector(".welcome-backdrop")).not.toBeNull();
    for (const h of handlers) expect(h).not.toHaveBeenCalled();
  });
});
