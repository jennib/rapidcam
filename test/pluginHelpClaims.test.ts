/**
 * The Plugins help topic quotes numbers, menu labels and controller names that
 * live in code. Each is pinned here to where it comes from, so a change there
 * reddens this file instead of leaving the help describing an app that moved.
 *
 * Written when the topic first shipped (2026-12-21): a fact-check found the
 * time limit stated as one number for every kind of plugin, while the sandbox
 * gives a part or command 4 s, a controller up to a minute and an importer
 * 10 s a file.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HELP_TOPICS } from "../src/docs/helpContent";
import { en } from "../src/i18n/locales/en";
import { postTimeoutMs, RUN_TIMEOUT_MS, TOOL_READ_TIMEOUT_MS } from "../src/plugins/sandboxHost";
import { millControllers } from "../src/cam/postprocessors/controllers";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const topic = HELP_TOPICS.find((h) => h.id === "plugins");
/** Every word the topic shows: bodies, tips, table cells and callouts. */
const text = topic ? JSON.stringify(topic) : "";

describe("the Plugins help topic", () => {
  it("exists, so every check below reads real text", () => {
    expect(topic).toBeDefined();
    expect(text).toContain("What a plugin can add");
  });

  it("states the sandbox's time limits as the sandbox sets them", () => {
    expect(RUN_TIMEOUT_MS % 1000).toBe(0);
    expect(text).toContain(`longer than ${RUN_TIMEOUT_MS / 1000} seconds is stopped`);
    // "up to a minute": the longest a post run may take, however long the program.
    expect(postTimeoutMs(Number.MAX_SAFE_INTEGER)).toBe(60_000);
    expect(text).toContain("up to a minute");
    expect(text).toContain(`gets ${TOOL_READ_TIMEOUT_MS / 1000} seconds a file`);
  });

  it("quotes the Plugins menu and Tool Library labels the app shows", () => {
    for (const label of [en.plugins.menuBrowse, en.plugins.install, en.plugins.menuManage]) {
      expect(text).toContain(`Plugins ▸ ${label}`);
    }
    expect(text).toContain(`Tool Library ▸ ${en.toolLibrary.import}`);
    expect(text).toContain(`${en.plugins.official} and ${en.plugins.community}`);
  });

  it("names every built-in mill controller beside the plugin ones", () => {
    // Built-ins only: no post plugin is installed in a unit test.
    const builtIn = millControllers().map((c) => c.label.split(" / ")[0]);
    expect(builtIn).toEqual(["GRBL", "LinuxCNC", "Smoothieware"]);
    expect(text).toContain("next to GRBL, LinuxCNC and Smoothieware");
  });

  it("puts no parentheses in a tip or table cell, where they draw as a key", () => {
    // helpDialog's formatTipText turns "(text)" in a tip or cell into a keyboard-key
    // chip, for shortcuts like (F1). Prose in brackets there lost its brackets and
    // drew as a key: "A controller (post-processor)" did, before this test.
    const sections = topic?.sections ?? [];
    const texts = sections.flatMap((s) => [...(s.tips ?? []), ...(s.table?.rows ?? []).flat()]);
    expect(texts.length).toBeGreaterThan(10);
    expect(texts.filter((x) => /\([^)]+\)/.test(x))).toEqual([]);
  });

  it("points at a plugin guide that ships", () => {
    expect(text).toContain("rapidcam.app/docs/plugins.md");
    expect(existsSync(join(repoRoot, "docs/plugins.md"))).toBe(true);
  });
});
