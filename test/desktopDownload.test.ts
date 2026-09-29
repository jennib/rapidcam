// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { showAboutDialog } from "../src/ui/aboutDialog";
import { HelpMenu } from "../src/ui/helpMenu";
import { webSerialUnsupportedMessage } from "../src/io/desktopDownload";

/**
 * The web app points at the desktop app from the Help menu, the About dialog
 * and the "no Web Serial" dead end — and never from inside the desktop app,
 * where offering to download the app you are running reads as a bug.
 *
 * The desktop app is detected by its preload bridge, `window.rcamDesktop`.
 */
const DOWNLOAD = "https://rcamhub.com/download";

function asDesktop(on: boolean): void {
  if (on) (window as unknown as { rcamDesktop: object }).rcamDesktop = { platform: "test" };
  else delete (window as unknown as { rcamDesktop?: object }).rcamDesktop;
}

function helpMenuItems(): string[] {
  const host = document.createElement("div");
  document.body.appendChild(host);
  new HelpMenu(host);
  host.querySelector("button")?.click();
  return [...document.querySelectorAll(".fmenu-item")].map((e) => e.textContent ?? "");
}

beforeEach(() => {
  document.body.innerHTML = "";
});
afterEach(() => asDesktop(false));

describe("on the web", () => {
  test("Help offers the desktop app, next to About (the control for the desktop case)", () => {
    const items = helpMenuItems();
    expect(items.some((t) => t.includes("About RapidCAM"))).toBe(true);
    expect(items.some((t) => t.includes("Download the Desktop App"))).toBe(true);
  });

  test("About says it exists and links to the download page", () => {
    showAboutDialog();
    const link = document.querySelector<HTMLAnchorElement>(".about-desktop a");
    expect(link?.href).toBe(DOWNLOAD);
    expect(link?.target).toBe("_blank");
  });

  test("the no-Web-Serial message offers the desktop app as the way to connect", () => {
    const box = document.createElement("div");
    box.append(webSerialUnsupportedMessage());
    expect(box.textContent).toMatch(/Chrome, Edge, or Chromium-based browsers/);
    expect(box.querySelector("a")?.href).toBe(DOWNLOAD);
  });
});

describe("inside the desktop app", () => {
  test("Help does not offer to download the app you are running", () => {
    asDesktop(true);
    const items = helpMenuItems();
    expect(items.some((t) => t.includes("About RapidCAM")), "control: the menu built").toBe(true);
    expect(items.some((t) => t.includes("Download the Desktop App"))).toBe(false);
  });

  test("About has no download line", () => {
    asDesktop(true);
    showAboutDialog();
    expect(document.querySelector(".about-dialog"), "control: About opened").not.toBeNull();
    expect(document.querySelector(".about-desktop")).toBeNull();
  });

  test("the no-Web-Serial message has no link", () => {
    asDesktop(true);
    const box = document.createElement("div");
    box.append(webSerialUnsupportedMessage());
    expect(box.textContent).toMatch(/Chrome, Edge, or Chromium-based browsers\.$/);
    expect(box.querySelector("a")).toBeNull();
  });
});

test("none of it calls the app free or open source (user-facing copy rule)", () => {
  const box = document.createElement("div");
  box.append(webSerialUnsupportedMessage());
  showAboutDialog();
  const text = `${box.textContent} ${document.querySelector(".about-desktop")?.textContent} ${helpMenuItems().join(" ")}`;
  expect(text).not.toMatch(/\bfree\b|open[- ]source/i);
});
