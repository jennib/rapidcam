/**
 * Render a {@link PostResult} as the markdown text an MCP tool hands back —
 * warnings, then each program's Apollo lint findings and fenced G-code.
 * Shared by `mcp/server.ts` (`post_gcode`, over text you pass in) and
 * `electron/mcpLive.ts` (`post_gcode`, over the desktop app's open document)
 * so the two answers can never drift apart.
 */
import type { PostResult } from "../src/cam/postPrograms";

export function formatPostResult(post: PostResult): string {
  const parts: string[] = [];
  for (const w of post.warnings) parts.push(`Warning · ${w}`);
  for (const p of post.programs) {
    parts.push(`## ${p.name} (${p.gcode.split("\n").length} lines)`);
    for (const f of p.lint)
      parts.push(`${f.severity === "error" ? "Error" : "Warning"} [${f.code}] ${f.message}`);
    if (p.lint.length === 0) parts.push("pre-flight lint: clean");
    parts.push(`\`\`\`gcode\n${p.gcode}\n\`\`\``);
  }
  return parts.join("\n\n");
}
