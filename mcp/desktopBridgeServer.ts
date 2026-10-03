/**
 * The bridge's MCP server, separate from `desktop-bridge.ts` (the stdio entry point) so a
 * test can connect to it in memory instead of spawning a process: that file starts reading
 * stdin the moment it is imported.
 *
 * A pure passthrough to `electron/mcpLive.ts` with ONE exception: while the desktop app is
 * unreachable it lists a single placeholder tool, {@link NOT_RUNNING_TOOL}, instead of an
 * empty tool list. An empty list shows the client a server with no tools and no
 * explanation, and the "app isn't running" message lives on the call path, which a client
 * with nothing to call never reaches.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";

/** The only tool listed while the app is unreachable. Never forwarded upstream. */
export const NOT_RUNNING_TOOL = "rapidcam_not_running";

export function notRunningMessage(liveUrl: URL): string {
  return (
    `RapidCAM's desktop app isn't reachable at ${liveUrl} — launch it with ` +
    `\`npm run desktop:dev\` (not \`npm run desktop\`; the live MCP server only starts in a dev-mode build).`
  );
}

export function createDesktopBridge(liveUrl: URL): Server {
  const notRunning = notRunningMessage(liveUrl);

  /**
   * A fresh client per call. The live server keeps no session between requests, calls here
   * are infrequent (interactive use), so there is nothing to gain from holding a connection
   * open across them, and it sidesteps ever having to detect and recover a stale one.
   */
  async function withUpstream<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({ name: "rapidcam-desktop-bridge", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(liveUrl));
    try {
      return await fn(client);
    } finally {
      await client.close();
    }
  }

  const placeholder: Tool = {
    name: NOT_RUNNING_TOOL,
    description: `${notRunning} Call this once it is running to refresh the tool list.`,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  };

  // `listChanged`: the placeholder's call announces the real tools once the app is up.
  const server = new Server(
    { name: "rapidcam-desktop", version: "1.0.0" },
    { capabilities: { tools: { listChanged: true } } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async (req) => {
    try {
      return await withUpstream((client) => client.listTools(req.params));
    } catch {
      return { tools: [placeholder] };
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (req.params.name === NOT_RUNNING_TOOL) {
      try {
        await withUpstream((client) => client.listTools());
      } catch (e) {
        return {
          content: [{ type: "text", text: `${notRunning}\n\n(${(e as Error).message})` }],
          isError: true,
        };
      }
      // Reachable now, so the client's list (just this placeholder) is stale.
      void server.sendToolListChanged().catch(() => {});
      return {
        content: [{ type: "text", text: "RapidCAM is running now. The tool list has changed — list tools again." }],
      };
    }
    try {
      return await withUpstream((client) => client.callTool(req.params));
    } catch (e) {
      return {
        content: [{ type: "text", text: `${notRunning}\n\n(${(e as Error).message})` }],
        isError: true,
      };
    }
  });

  return server;
}
