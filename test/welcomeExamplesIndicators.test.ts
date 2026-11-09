// @vitest-environment happy-dom
import { describe, test, expect, beforeEach } from "vitest";
import { getExamples, getExampleKind } from "../src/io/examples";
import { showWelcomeScreen } from "../src/ui/welcomeScreen";

describe("Welcome Screen Example Indicators & Classification", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  test("correctly identifies machine process (CNC vs Laser) and stock format (Flat vs Rotary)", () => {
    const examples = getExamples();
    expect(examples.length).toBeGreaterThan(0);

    const dowel = examples.find(
      (e) => e.file.name === "Rotary Spiral Dowel" || e.name.includes("Rotary Spiral"),
    );
    expect(dowel).toBeDefined();
    const dowelKind = getExampleKind(dowel!.file);
    expect(dowelKind.process).toBe("cnc");
    expect(dowelKind.stock).toBe("rotary");
    expect(dowelKind.label).toBe("Rotary CNC");
    expect(dowelKind.isLaser).toBe(false);
    expect(dowelKind.isRotary).toBe(true);

    const tumbler = examples.find(
      (e) => e.file.name === "Tumbler Wrap" || e.name.includes("Tumbler"),
    );
    expect(tumbler).toBeDefined();
    const tumblerKind = getExampleKind(tumbler!.file);
    expect(tumblerKind.process).toBe("laser");
    expect(tumblerKind.stock).toBe("rotary");
    expect(tumblerKind.label).toBe("Rotary Laser");
    expect(tumblerKind.isLaser).toBe(true);
    expect(tumblerKind.isRotary).toBe(true);

    const laserCoaster = examples.find(
      (e) => e.file.name === "Laser Coaster" || e.name.includes("Laser Coaster"),
    );
    expect(laserCoaster).toBeDefined();
    const laserCoasterKind = getExampleKind(laserCoaster!.file);
    expect(laserCoasterKind.process).toBe("laser");
    expect(laserCoasterKind.stock).toBe("flat");
    expect(laserCoasterKind.label).toBe("Flat Laser");
    expect(laserCoasterKind.isLaser).toBe(true);
    expect(laserCoasterKind.isRotary).toBe(false);

    const plate = examples.find(
      (e) => e.file.name === "Mounting Plate" || e.name === "Mounting Plate",
    );
    expect(plate).toBeDefined();
    const plateKind = getExampleKind(plate!.file);
    expect(plateKind.process).toBe("cnc");
    expect(plateKind.stock).toBe("flat");
    expect(plateKind.label).toBe("Flat CNC");
    expect(plateKind.isLaser).toBe(false);
    expect(plateKind.isRotary).toBe(false);
  });

  test("welcome screen renders kind badges and separate process & stock filter groups", () => {
    showWelcomeScreen(
      () => {},
      () => {},
      () => {},
      () => {},
      () => {},
    );

    const backdrop = document.querySelector(".welcome-backdrop");
    expect(backdrop).not.toBeNull();

    const cards = document.querySelectorAll(".welcome-example-card");
    expect(cards.length).toBeGreaterThan(10);

    // Every card should have a machine kind badge
    const badges = document.querySelectorAll(".welcome-example-kind-badge");
    expect(badges.length).toBe(cards.length);

    const badgeTexts = Array.from(badges).map((b) => b.textContent?.trim());
    expect(badgeTexts).toContain("Flat CNC");
    expect(badgeTexts).toContain("Rotary CNC");
    expect(badgeTexts).toContain("Flat Laser");
    expect(badgeTexts).toContain("Rotary Laser");
    expect(badgeTexts).toContain("Tufting");

    // Filter buttons in Process and Stock groups
    const processBtns = document.querySelectorAll<HTMLButtonElement>(
      'button[data-filter-type="process"]',
    );
    // All, CNC, Laser, Tufting — Tufting only because a tufting example ships.
    expect(processBtns.length).toBe(4);

    const stockBtns = document.querySelectorAll<HTMLButtonElement>(
      'button[data-filter-type="stock"]',
    );
    expect(stockBtns.length).toBe(3); // All, Flat, Rotary

    const cncBtn = Array.from(processBtns).find((b) => b.dataset.value === "cnc")!;
    const laserBtn = Array.from(processBtns).find((b) => b.dataset.value === "laser")!;
    const allProcessBtn = Array.from(processBtns).find((b) => b.dataset.value === "all")!;
    const tuftingBtn = Array.from(processBtns).find((b) => b.dataset.value === "tufting")!;

    const flatBtn = Array.from(stockBtns).find((b) => b.dataset.value === "flat")!;
    const rotaryBtn = Array.from(stockBtns).find((b) => b.dataset.value === "rotary")!;
    const allStockBtn = Array.from(stockBtns).find((b) => b.dataset.value === "all")!;

    const getVisibleCards = () =>
      Array.from(cards).filter((c) => (c as HTMLElement).style.display !== "none") as HTMLElement[];

    // 1. Initial state: All Process + All Stock -> all cards visible
    expect(getVisibleCards().length).toBe(cards.length);

    // 2. Select Laser (Stock is still All) -> shows all laser examples (Flat Laser + Rotary Laser)
    laserBtn.click();
    expect(laserBtn.classList.contains("welcome-filter-btn--active")).toBe(true);
    const laserCards = getVisibleCards();
    expect(laserCards.length).toBe(4); // Laser Coaster, Round Bar Center Finder (Laser), Fold-Up Tray, Tumbler Wrap
    for (const c of laserCards) {
      expect(c.dataset.process).toBe("laser");
    }

    // 3. Select Laser + Rotary -> shows only Rotary Laser (Tumbler Wrap)
    rotaryBtn.click();
    expect(rotaryBtn.classList.contains("welcome-filter-btn--active")).toBe(true);
    const rotaryLaserCards = getVisibleCards();
    expect(rotaryLaserCards.length).toBe(1);
    expect(rotaryLaserCards[0].dataset.process).toBe("laser");
    expect(rotaryLaserCards[0].dataset.stock).toBe("rotary");

    // 4. Select CNC + Rotary -> shows only Rotary CNC (Rotary Spiral Dowel)
    cncBtn.click();
    expect(cncBtn.classList.contains("welcome-filter-btn--active")).toBe(true);
    const rotaryCncCards = getVisibleCards();
    expect(rotaryCncCards.length).toBe(1);
    expect(rotaryCncCards[0].dataset.process).toBe("cnc");
    expect(rotaryCncCards[0].dataset.stock).toBe("rotary");

    // 5. Select CNC + Flat -> shows all Flat CNC examples
    flatBtn.click();
    expect(flatBtn.classList.contains("welcome-filter-btn--active")).toBe(true);
    const flatCncCards = getVisibleCards();
    expect(flatCncCards.length).toBe(cards.length - 6); // less 4 laser, 1 rotary CNC, 1 tufting
    for (const c of flatCncCards) {
      expect(c.dataset.process).toBe("cnc");
      expect(c.dataset.stock).toBe("flat");
    }

    // 6. Select Tufting (Stock: Flat) -> only the tufting example
    tuftingBtn.click();
    const tuftingCards = getVisibleCards();
    expect(tuftingCards.length).toBe(1);
    expect(tuftingCards[0].dataset.process).toBe("tufting");

    // 7. Reset to All Process + All Stock -> all cards visible
    allProcessBtn.click();
    allStockBtn.click();
    expect(getVisibleCards().length).toBe(cards.length);
  });
});
