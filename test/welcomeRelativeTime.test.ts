// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { formatRelativeTime } from "../src/ui/welcomeScreen";

/**
 * The Recent list's dates read in one style. It used to switch from "3d ago"
 * to a numeric "9/16/2026" at one week, so neighbouring rows looked like two
 * different formats.
 */
const now = new Date(2026, 8, 25, 12, 0, 0).getTime(); // 25 Sep 2026, noon
const ago = (ms: number) => formatRelativeTime(now - ms, now);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

test("recent times read in words up to a week", () => {
  expect(ago(20_000)).toBe("Just now");
  expect(ago(9 * MIN)).toBe("9 min ago");
  expect(ago(3 * HOUR)).toBe("3 h ago");
  expect(ago(1 * DAY)).toBe("Yesterday");
  expect(ago(3 * DAY)).toBe("3 days ago");
});

test("older ones as a short month and day, with the year only when it differs", () => {
  const sameYear = ago(9 * DAY); // 16 Sep 2026
  expect(sameYear).toMatch(/Sep/);
  expect(sameYear).toMatch(/16/);
  expect(sameYear).not.toMatch(/2026/);
  expect(sameYear).not.toMatch(/\d+\/\d+/); // never the numeric 9/16/2026 form
  const lastYear = formatRelativeTime(new Date(2025, 10, 2).getTime(), now);
  expect(lastYear).toMatch(/2025/);
});
