// @vitest-environment happy-dom
import { describe, test, expect, beforeEach, vi } from "vitest";
import { showWelcomeScreen, closeWelcomeScreen } from "../src/ui/welcomeScreen";
import { hubOrigin } from "../src/io/rcamhub";

describe("Welcome screen: link to the hub", () => {
  beforeEach(() => {
    closeWelcomeScreen();
    document.body.innerHTML = "";
  });

  function open(handlers = [vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn()]) {
    showWelcomeScreen(handlers[0], handlers[1], handlers[2], handlers[3], handlers[4]);
    return handlers;
  }

  test("the Start column has a real link to the hub's gallery that opens in a new tab", () => {
    open();
    const link = document.querySelector<HTMLAnchorElement>(
      ".welcome-section--start a.welcome-card",
    );
    expect(link).not.toBeNull();
    expect(link!.getAttribute("href")).toBe(`${hubOrigin()}/gallery`);
    expect(link!.target).toBe("_blank");
    // noopener: the hub must not get a handle on the editor window.
    expect(link!.rel).toContain("noopener");
  });

  test("it is labelled, not an empty box", () => {
    open();
    const link = document.querySelector<HTMLAnchorElement>("a.welcome-card")!;
    expect(link.querySelector(".welcome-card-title")?.textContent).toBe("Browse rcamhub");
    expect(link.querySelector(".welcome-card-desc")?.textContent?.length).toBeGreaterThan(10);
  });

  test("following it leaves the splash up and starts no project", () => {
    const handlers = open();
    // Stop happy-dom actually navigating; what is under test is our own handlers.
    document.addEventListener("click", (e) => e.preventDefault(), true);
    document.querySelector<HTMLAnchorElement>("a.welcome-card")!.click();
    expect(document.querySelector(".welcome-backdrop")).not.toBeNull();
    for (const h of handlers) expect(h).not.toHaveBeenCalled();
  });
});
