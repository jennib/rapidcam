/**
 * Assembles the single-fetch llms.txt bundle (`llms-full.txt`) from its parts.
 *
 * The .rcam authoring contract is published two ways: `llms.txt` (an index) and
 * `llms-full.txt` (the index plus every linked document inlined, for fetch tools
 * that cannot follow links out of a fetched page). This module is the one
 * assembler both publishers share — `vite.config.ts` (the live site) and
 * `scripts/stage-format-publish.ts` (the public format mirror) — so the two can
 * never drift apart.
 */

export interface LlmsFullParts {
  llmsTxt: string;
  formatGuide: string;
  schema: string;
  aiGuide: string;
  versionControl: string;
}

const BANNER_URLS = {
  formatGuide: "https://rcamhub.com/docs/rcam-format-v3.md",
  schema: "https://rcamhub.com/schema/rcam-v3.schema.json",
  aiGuide: "https://rcamhub.com/docs/ai-integration.md",
  versionControl: "https://rcamhub.com/docs/version-control.md",
} as const;

function banner(title: string, url: string): string {
  return `\n\n${"=".repeat(78)}\nSECTION: ${title}\nCanonical URL: ${url}\n${"=".repeat(78)}\n\n`;
}

export function assembleLlmsFull(parts: LlmsFullParts): string {
  const trim = (s: string) => s.trimEnd();
  return (
    trim(parts.llmsTxt) +
    banner(".rcam format guide", BANNER_URLS.formatGuide) +
    trim(parts.formatGuide) +
    banner(".rcam JSON Schema (draft 2020-12)", BANNER_URLS.schema) +
    "```json\n" +
    trim(parts.schema) +
    "\n```" +
    banner("AI integration guide", BANNER_URLS.aiGuide) +
    trim(parts.aiGuide) +
    banner("Version control guide", BANNER_URLS.versionControl) +
    trim(parts.versionControl) +
    "\n"
  );
}
