/**
 * Stdio<->HTTP proxy for `electron/mcpLive.ts`, the desktop app's LIVE MCP
 * server. Claude Desktop only spawns stdio MCP servers from its config — it
 * cannot attach to a server already running inside another app's process —
 * so this is the thing actually registered there; every call it gets is
 * forwarded, unmodified, to the RapidCAM window that's actually open.
 *
 * Register it with Claude Desktop (edit claude_desktop_config.json):
 *   {
 *     "mcpServers": {
 *       "rapidcam-desktop": {
 *         "command": "npx",
 *         "args": ["tsx", "mcp/desktop-bridge.ts"],
 *         "cwd": "<this repo's absolute path>"
 *       }
 *     }
 *   }
 *
 * Needs `npm run desktop:dev` running (dev-mode build, live MCP server on
 * 127.0.0.1) — a plain `npm run desktop` build has nothing listening. A pure
 * passthrough deliberately: it never lists a fixed tool set, so a tool added
 * to mcpLive.ts needs no change here. The one thing it adds is a placeholder
 * tool that says the app isn't running while that is true; the server itself
 * is in `desktopBridgeServer.ts`, which a test can drive without this file's
 * stdin handling.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createDesktopBridge } from "./desktopBridgeServer";

const LIVE_MCP_PORT = Number(process.env.RAPIDCAM_MCP_PORT) || 47823;
const LIVE_URL = new URL(`http://127.0.0.1:${LIVE_MCP_PORT}/`);

const server = createDesktopBridge(LIVE_URL);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  transport.onclose = () => process.exit(0);
  process.stdin.on("end", () => process.exit(0));
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
  console.error(`[rcam-mcp-desktop-bridge] ready (stdio) — forwarding to ${LIVE_URL}`);
}

main().catch((e) => {
  console.error("[rcam-mcp-desktop-bridge] fatal:", e);
  process.exit(1);
});
