// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DISCLAIMER_VERSION,
  disclaimerAccepted,
  recordDisclaimerAccepted,
} from "../src/core/disclaimer";
import { StorageKeys } from "../src/core/storageKeys";
import { showDisclaimerDialog, showDisclaimerGate } from "../src/ui/disclaimerDialog";
import { closeAllModals, isModalOpen } from "../src/ui/modal";

/**
 * The safety notice is the one screen every person meets before anything else, so its
 * promises get a test each. The e2e spec (disclaimer-gate.e2e.ts) drives the real boot;
 * this holds the gate's behaviour and the agreement's bookkeeping.
 *
 * The notice is a claim that nothing behind it is reachable until it is agreed to. That is
 * only true while the gate survives Escape, outside clicks and a document swap, so those
 * are asserted, not described.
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

describe("the first-launch gate", () => {
  it("resolves at once and draws nothing once the current notice is agreed to", async () => {
    recordDisclaimerAccepted();
    const shown = showDisclaimerGate();
    expect(gate()).toBeNull();
    await expect(shown).resolves.toBeUndefined();
  });

  it("holds the app until the box is ticked and Agree is pressed", async () => {
    const booted = vi.fn();
    const shown = showDisclaimerGate().then(booted);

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
    await shown;
    expect(booted).toHaveBeenCalledOnce();
    expect(disclaimerAccepted()).toBe(true);
    expect(gate()).toBeNull();
  });

  it("cannot be dismissed by Escape, by a document swap, or by a click outside the panel", () => {
    void showDisclaimerGate();

    pressEscape();
    closeAllModals();
    gate()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(gate()).not.toBeNull();
    expect(isModalOpen()).toBe(true);
    expect(disclaimerAccepted()).toBe(false);
  });

  it("keeps the rest of the app's shortcuts off while it is up", () => {
    void showDisclaimerGate();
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
