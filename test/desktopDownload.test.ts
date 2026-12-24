// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { showAboutDialog } from "../src/ui/aboutDialog";
import { HelpMenu } from "../src/ui/helpMenu";
import { webSerialUnsupportedMessage } from "../src/io/desktopDownload";
import { CADDocument } from "../src/model/document";
import { TopBar, type TopBarCallbacks } from "../src/ui/topBar";

/**
 * The web app points at the desktop app from the top bar, the Help menu, the
 * About dialog and the "no Web Serial" dead end — and never from inside the desktop app,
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

/** The whole top bar, as the app builds it. */
function topBar(): HTMLElement {
  const host = document.createElement("header");
  document.body.appendChild(host);
  const nothing = new Proxy({}, { get: () => () => false });
  const callbacks = new Proxy(
    {},
    { get: (_, key) => (/^(file|edit|insert|plugins|view)$/.test(String(key)) ? nothing : () => "") },
  ) as TopBarCallbacks;
  new TopBar(host, new CADDocument({ width: 100, height: 100 }), callbacks);
  return host;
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

  test("the top bar has a button to the download page, in a new tab", () => {
    const link = topBar().querySelector<HTMLAnchorElement>(".desktop-app-btn");
    expect(link?.textContent).toBe("Desktop app");
    expect(link?.getAttribute("aria-label")).toBe("Desktop app");
    expect(link?.href).toBe(DOWNLOAD);
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toContain("noopener");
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

  test("the top bar has no button to it", () => {
    asDesktop(true);
    const bar = topBar();
    expect(bar.querySelector(".hub-link"), "control: the bar built").not.toBeNull();
    expect(bar.querySelector(".desktop-app-btn")).toBeNull();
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
