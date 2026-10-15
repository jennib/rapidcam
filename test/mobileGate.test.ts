// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../src/i18n";
import {
  GALLERY_URL,
  needsDesktopGate,
  type ScreenFacts,
  showMobileGate,
} from "../src/ui/mobileGate";

/**
 * The phone landing. Two things matter and neither is the wording.
 *
 * The rule for WHO is gated is pinned as a table: it moved out of `main.ts`
 * verbatim, and a threshold quietly widening would put the gate in front of
 * laptops, which is the opposite of what it is for.
 *
 * And the visitor must leave with something: the address to open on the
 * computer, handed to the phone's share sheet, or copied when there is none.
 * The address must carry the `#` fragment, because a shared design travels in it.
 */

describe("needsDesktopGate", () => {
  const laptop: ScreenFacts = {
    innerWidth: 1440,
    innerHeight: 800,
    maxTouchPoints: 0,
    finePointer: true,
  };
  const cases: [string, Partial<ScreenFacts>, boolean][] = [
    ["a laptop is not gated", {}, false],
    ["exactly 1024 x 600 is not gated", { innerWidth: 1024, innerHeight: 600 }, false],
    ["1023 wide is gated", { innerWidth: 1023 }, true],
    ["599 tall is gated", { innerHeight: 599 }, true],
    [
      "a phone is gated",
      { innerWidth: 390, innerHeight: 844, maxTouchPoints: 5, finePointer: false },
      true,
    ],
    // A big touch-only screen (a tablet) is gated; a touchscreen laptop, whose
    // primary pointer is still fine, is not.
    ["a large tablet (touch only) is gated", { maxTouchPoints: 5, finePointer: false }, true],
    ["a touchscreen laptop is not gated", { maxTouchPoints: 10, finePointer: true }, false],
    ["one touch point is not touch-only", { maxTouchPoints: 1, finePointer: false }, false],
  ];
  for (const [name, over, want] of cases) {
    it(name, () => expect(needsDesktopGate({ ...laptop, ...over })).toBe(want));
  }
});

describe("showMobileGate", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  const click = (sel: string) =>
    (document.querySelector(sel) as HTMLElement).dispatchEvent(
      new Event("click", { bubbles: true }),
    );

  it("offers the pitch, a way to send the link, the gallery, and the way in", () => {
    showMobileGate(() => {});
    expect(document.querySelectorAll(".mobile-warning")).toHaveLength(1);
    expect(document.querySelector(".mobile-warning-lead")?.textContent).toBe(t("mobileGate.lead"));
    expect(document.querySelector(".mobile-warning-primary")?.textContent).toBe(
      t("mobileGate.send"),
    );
    const link = document.querySelector(".mobile-warning-link") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(GALLERY_URL);
    expect(link.rel).toContain("noopener");
    expect(document.querySelector(".mobile-warning-continue")?.textContent).toBe(
      t("mobileGate.continue"),
    );
  });

  it("hands the full address, fragment included, to the share sheet", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    history.replaceState(null, "", "/#d=abc123");
    showMobileGate(() => {});
    click(".mobile-warning-primary");
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const arg = share.mock.calls[0][0];
    expect(arg.url).toBe(location.href);
    expect(arg.url).toContain("#d=abc123");
    expect(arg.title).toBe("RapidCAM");
  });

  it("copies the address when there is no share sheet, and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    showMobileGate(() => {});
    click(".mobile-warning-primary");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(location.href));
    expect(document.querySelector(".mobile-warning-primary")?.textContent).toBe(
      t("mobileGate.copied"),
    );
  });

  it("falls back to copying when the share sheet fails, but not when it is merely dismissed", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const dismissed = Object.assign(new Error("cancelled"), { name: "AbortError" });
    Object.defineProperty(navigator, "share", {
      value: vi.fn().mockRejectedValue(dismissed),
      configurable: true,
    });
    showMobileGate(() => {});
    click(".mobile-warning-primary");
    await new Promise((r) => setTimeout(r, 20));
    expect(writeText).not.toHaveBeenCalled();
    expect(document.querySelector(".mobile-warning-primary")?.textContent).toBe(
      t("mobileGate.send"),
    );

    document.body.innerHTML = "";
    Object.defineProperty(navigator, "share", {
      value: vi.fn().mockRejectedValue(new Error("NotAllowedError")),
      configurable: true,
    });
    showMobileGate(() => {});
    click(".mobile-warning-primary");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  });

  it("removes the card and boots the editor on 'continue anyway'", () => {
    const boot = vi.fn();
    showMobileGate(boot);
    click(".mobile-warning-continue");
    expect(document.querySelector(".mobile-warning")).toBeNull();
    expect(boot).toHaveBeenCalledTimes(1);
  });

  // A mouse on a narrow window is a computer. Telling it to "open RapidCAM on your
  // computer" is wrong; it should be told the width and how to fix it.
  it("a narrow desktop window is told its width and to widen it, not sent to a phone", () => {
    showMobileGate(() => {}, { innerWidth: 900, innerHeight: 800, maxTouchPoints: 0, finePointer: true });
    const body = document.querySelector(".mobile-warning-body")?.textContent ?? "";
    expect(body).toBe(t("mobileGate.narrowBody", { width: 900 }));
    expect(body).toContain("900");
    expect(body).not.toContain(t("mobileGate.body"));
  });

  it("a phone keeps the original copy", () => {
    showMobileGate(() => {}, { innerWidth: 390, innerHeight: 844, maxTouchPoints: 5, finePointer: false });
    expect(document.querySelector(".mobile-warning-body")?.textContent).toBe(t("mobileGate.body"));
  });
});
