import { describe, expect, test } from "vitest";
import { hubDesignUrl, hubDownloadUrl, parseHubRef } from "../src/io/rcamhub";

/**
 * The `#hub=` fragment carries a REFERENCE to a design, never a URL.
 *
 * That distinction is the whole security story of opening a design from
 * rcamhub. Given a URL, this app would become something that fetches whatever
 * address a link hands it — on a page where somebody's work is open, reachable
 * by anyone who can get a link in front of them. Given a reference, the only
 * thing a link can choose is which design on rcamhub.com to open.
 *
 * So parseHubRef is the boundary, and these are the inputs that would cross it
 * if it were written with a split and a trim.
 */

describe("parseHubRef", () => {
  test("accepts a plain username/slug", () => {
    expect(parseHubRef("jennib/v-carve-sign")).toEqual({
      username: "jennib",
      slug: "v-carve-sign",
    });
  });

  test("lowercases, since hub handles and slugs are lowercase", () => {
    expect(parseHubRef("JenniB/V-Carve-Sign")).toEqual({
      username: "jennib",
      slug: "v-carve-sign",
    });
  });

  test("refuses anything that could redirect the fetch elsewhere", () => {
    for (const bad of [
      "https://evil.example/designs/a/b",
      "//evil.example/a/b",
      "http://rcamhub.com/a/b",
      "../../etc/passwd",
      "jennib/../../admin",
      "jennib/v-carve-sign/../../../secret",
      "evil.example/a",
      "jennib/v-carve-sign?next=https://evil.example",
      "jennib/v-carve-sign#x",
      "jennib%2F..%2Fadmin/x",
    ]) {
      expect(parseHubRef(bad), `should have refused: ${bad}`).toBeNull();
    }
  });

  test("refuses the shapes the hub itself would never produce", () => {
    for (const bad of [
      "",
      "jennib",
      "jennib/",
      "/v-carve-sign",
      "a/b/c",
      "ab/x", // username shorter than the hub's 3-char minimum
      "-jennib/design", // hub usernames cannot start with a separator
      "jennib-/design",
      "jennib/-design",
      "jennib/design-",
      "jenni b/design",
      "jennib/de sign",
    ]) {
      expect(parseHubRef(bad), `should have refused: ${bad}`).toBeNull();
    }
  });

  test("builds URLs on rcamhub and nowhere else", () => {
    const ref = parseHubRef("jennib/v-carve-sign")!;
    expect(hubDownloadUrl(ref)).toBe(
      "https://rcamhub.com/designs/jennib/v-carve-sign/download",
    );
    expect(hubDesignUrl(ref)).toBe("https://rcamhub.com/designs/jennib/v-carve-sign");
  });
});
