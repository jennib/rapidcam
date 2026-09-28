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
 * to mcpLive.ts needs no change here.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const LIVE_MCP_PORT = Number(process.env.RAPIDCAM_MCP_PORT) || 47823;
const LIVE_URL = new URL(`http://127.0.0.1:${LIVE_MCP_PORT}/`);

const NOT_RUNNING =
  `RapidCAM's desktop app isn't reachable at ${LIVE_URL} — launch it with ` +
  `\`npm run desktop:dev\` (not \`npm run desktop\`; the live MCP server only starts in a dev-mode build).`;

/** A fresh client per call: the live server is stateful per-connection, but
 *  calls here are infrequent (interactive use), so there's nothing to gain
 *  from holding a connection open across them, and it sidesteps ever having
 *  to detect and recover a stale one. */
async function withUpstream<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: "rapidcam-desktop-bridge", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(LIVE_URL));
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

const server = new Server(
  { name: "rapidcam-desktop", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async (req) => {
  try {
    return await withUpstream((client) => client.listTools(req.params));
  } catch {
    return { tools: [] };
  }
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    return await withUpstream((client) => client.callTool(req.params));
  } catch (e) {
    return {
      content: [{ type: "text", text: `${NOT_RUNNING}\n\n(${(e as Error).message})` }],
      isError: true,
    };
  }
});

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
