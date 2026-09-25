// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { consumeSharedDesign, shareUrlForFile } from "../src/io/shareLink";

/**
 * A share link carries the whole design in its fragment (`#d=…`). The privacy
 * policy (public/privacy.html) says that design is removed from the page address
 * BEFORE analytics starts, so a page view can never record it.
 *
 * That holds only because `consumeSharedDesign` clears the fragment
 * SYNCHRONOUSLY — before its first `await` — and App's constructor calls it
 * before main.ts reaches `showConsentBannerIfNeeded()`, which is what starts
 * analytics (itself only after an async import). A refactor that awaits anything
 * above the `replaceState` would leave the design in the URL while PostHog
 * records its first page view.
 */
describe("a share link's design leaves the address bar immediately", () => {
  it("the fragment is gone before consumeSharedDesign has even resolved", async () => {
    const url = await shareUrlForFile(
      { version: 3, name: "Secret part", entities: [] } as never,
      "https://rapidcam.app/",
    );
    history.replaceState(null, "", new URL(url).hash ? `/${new URL(url).hash}` : "/");
    expect(location.hash.startsWith("#d=")).toBe(true); // control: the design is there

    const pending = consumeSharedDesign(); // deliberately NOT awaited
    expect(location.hash).toBe("");
    await pending;
  });

  it("an ordinary visit is left alone (control)", async () => {
    history.replaceState(null, "", "/#other=1");
    expect(await consumeSharedDesign()).toBeNull();
    expect(location.hash).toBe("#other=1");
  });
});
