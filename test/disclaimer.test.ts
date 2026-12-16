// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DISCLAIMER_VERSION,
  disclaimerAccepted,
  recordDisclaimerAccepted,
} from "../src/core/disclaimer";
import { StorageKeys } from "../src/core/storageKeys";
import { requireSafetyAgreement, showDisclaimerDialog } from "../src/ui/disclaimerDialog";
import { closeAllModals, isModalOpen } from "../src/ui/modal";

/**
 * The safety notice is asked for the first time a program would leave the app, not on
 * launch. Its promises get a test each: nothing is recorded without the box ticked, and
 * declining resolves false so the export that asked stops. Which exports ask is held in
 * safetyAgreementAtExport.test.ts; the e2e spec (disclaimer-gate.e2e.ts) drives the app.
 */

const pressEscape = () =>
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

const gate = () => document.querySelector<HTMLElement>(".disclaimer-backdrop");
const checkbox = () => document.querySelector<HTMLInputElement>(".disclaimer-check");
const agreeButton = () => document.querySelector<HTMLButtonElement>(".disclaimer-agree");

/** Agree through the gate, so the shared modal stack is left empty for the next test. */
function agreeThroughGate(): void {
  const box = checkbox();
  if (!box) return;
  box.checked = true;
  box.dispatchEvent(new Event("change"));
  agreeButton()?.click();
}

afterEach(() => {
  vi.unstubAllGlobals();
  closeAllModals();
  agreeThroughGate();
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("agreement is kept per version of the notice", () => {
  it("a fresh profile has not agreed", () => {
    expect(disclaimerAccepted()).toBe(false);
  });

  it("agreeing records the current version, and that counts", () => {
    recordDisclaimerAccepted();
    expect(localStorage.getItem(StorageKeys.disclaimerAccepted)).toBe(DISCLAIMER_VERSION);
    expect(disclaimerAccepted()).toBe(true);
  });

  it("an agreement to an older version does not count, so a changed notice is asked again", () => {
    localStorage.setItem(StorageKeys.disclaimerAccepted, "2020-01-01");
    expect(disclaimerAccepted()).toBe(false);
  });

  it("storage that cannot be read counts as not agreed, rather than as agreed", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage blocked");
      },
    });
    expect(disclaimerAccepted()).toBe(false);
  });

  it("storage that refuses the write does not throw; the notice simply returns next launch", () => {
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("quota");
      },
    });
    expect(() => recordDisclaimerAccepted()).not.toThrow();
  });
});

describe("asking for the agreement before a program leaves", () => {
  const cancelButton = () => document.querySelector<HTMLButtonElement>(".disclaimer-cancel");

  it("resolves true at once and draws nothing once the current notice is agreed to", async () => {
    recordDisclaimerAccepted();
    const asked = requireSafetyAgreement();
    expect(gate()).toBeNull();
    await expect(asked).resolves.toBe(true);
  });

  it("resolves true only once the box is ticked and Agree is pressed, and records it", async () => {
    const asked = requireSafetyAgreement();

    expect(gate()).not.toBeNull();
    expect(agreeButton()?.disabled).toBe(true);

    // Agree without the box does nothing: the button is disabled, and the handler checks too.
    agreeButton()?.click();
    expect(disclaimerAccepted()).toBe(false);
    expect(gate()).not.toBeNull();

    checkbox()!.checked = true;
    checkbox()!.dispatchEvent(new Event("change"));
    expect(agreeButton()?.disabled).toBe(false);

    agreeButton()?.click();
    await expect(asked).resolves.toBe(true);
    expect(disclaimerAccepted()).toBe(true);
    expect(gate()).toBeNull();
  });

  it.each([
    ["Cancel", () => cancelButton()!.click()],
    ["Escape", pressEscape],
    ["a click outside the panel", () => gate()!.dispatchEvent(new MouseEvent("click", { bubbles: true }))],
    ["a document swap", () => closeAllModals()],
  ])("%s declines: resolves false, records nothing, and closes", async (_how, decline) => {
    const asked = requireSafetyAgreement();
    decline();
    await expect(asked).resolves.toBe(false);
    expect(disclaimerAccepted()).toBe(false);
    expect(gate()).toBeNull();
    expect(isModalOpen()).toBe(false);
  });

  it("a ticked box is still not agreement: Cancel after ticking records nothing", async () => {
    const asked = requireSafetyAgreement();
    checkbox()!.checked = true;
    checkbox()!.dispatchEvent(new Event("change"));
    cancelButton()!.click();
    await expect(asked).resolves.toBe(false);
    expect(disclaimerAccepted()).toBe(false);
  });

  it("asks again after a decline: declining is not remembered", async () => {
    const first = requireSafetyAgreement();
    cancelButton()!.click();
    await first;
    void requireSafetyAgreement();
    expect(gate()).not.toBeNull();
  });

  it("a second request while it is up joins it instead of stacking a second notice", async () => {
    const a = requireSafetyAgreement();
    const b = requireSafetyAgreement();
    expect(document.querySelectorAll(".disclaimer-backdrop")).toHaveLength(1);
    agreeThroughGate();
    await expect(Promise.all([a, b])).resolves.toEqual([true, true]);
  });

  it("keeps the rest of the app's shortcuts off while it is up", () => {
    void requireSafetyAgreement();
    expect(isModalOpen()).toBe(true);
  });
});

describe("Help → Safety & Disclaimer", () => {
  it("is read only: no box to tick, and opening it records nothing", () => {
    showDisclaimerDialog();
    expect(gate()).not.toBeNull();
    expect(checkbox()).toBeNull();
    expect(localStorage.getItem(StorageKeys.disclaimerAccepted)).toBeNull();
  });

  it("carries the same sections as the gate", () => {
    showDisclaimerDialog();
    // Four headed sections: checking the program, machine safety, no warranty, liability.
    expect(gate()!.querySelectorAll(".disclaimer-heading")).toHaveLength(4);
  });

  it("closes with Escape", () => {
    showDisclaimerDialog();
    pressEscape();
    expect(gate()).toBeNull();
  });

  it("closes with its close button", () => {
    showDisclaimerDialog();
    gate()!.querySelector<HTMLButtonElement>(".about-close")!.click();
    expect(gate()).toBeNull();
  });

  it("closes on a click outside the panel", () => {
    showDisclaimerDialog();
    gate()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(gate()).toBeNull();
  });
});
