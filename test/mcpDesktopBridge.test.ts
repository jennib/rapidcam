// @vitest-environment node
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import type { BrowserWindow } from "electron";
import { describe, expect, test, vi } from "vitest";
import { createLiveMcpHttpServer } from "../electron/mcpLive";
import { createDesktopBridge, NOT_RUNNING_TOOL, notRunningMessage } from "../mcp/desktopBridgeServer";
import { freePort, listen, onTestEnd } from "./support/loopback";

/**
 * `mcp/desktop-bridge.ts` — the stdio process Claude Desktop actually spawns — in front of
 * the live server in `electron/mcpLive.ts`.
 *
 * The bridge used to answer "no tools" when the app was not running. The explanation lived on
 * the call path, which a client with nothing to call never reaches, so the user saw a server
 * with no tools and no reason. While the app is unreachable it now lists one placeholder tool
 * that carries the reason.
 */

/** A window whose page answers `list_features` and nothing else. */
const WINDOW = {
  isDestroyed: () => false,
  webContents: { executeJavaScript: async () => [], capturePage: async () => ({ toPNG: () => Buffer.alloc(0) }) },
} as unknown as BrowserWindow;

const LIVE_TOOLS = 11;

/** A bridge pointed at `url`, with a client attached over an in-memory pipe (no process spawned). */
async function bridgeTo(url: URL): Promise<Client> {
  const [clientSide, bridgeSide] = InMemoryTransport.createLinkedPair();
  const bridge = createDesktopBridge(url);
  await bridge.connect(bridgeSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  onTestEnd(async () => {
    await client.close();
    await bridge.close();
  });
  return client;
}

const urlOf = (port: number) => new URL(`http://127.0.0.1:${port}/`);

describe("with the desktop app running", () => {
  test("it is a plain passthrough: the live tools, no placeholder", async () => {
    const port = await listen(createLiveMcpHttpServer(() => WINDOW));
    const client = await bridgeTo(urlOf(port));

    const { tools } = await client.listTools();

    expect(tools).toHaveLength(LIVE_TOOLS);
    expect(tools.map((t) => t.name)).toContain("create_entity");
    expect(tools.map((t) => t.name)).not.toContain(NOT_RUNNING_TOOL);
  });

  test("a call is forwarded and its answer comes back", async () => {
    const port = await listen(createLiveMcpHttpServer(() => WINDOW));
    const client = await bridgeTo(urlOf(port));

    const res = await client.callTool({ name: "list_features", arguments: {} });

    expect(res.isError).toBeFalsy();
    expect(res.content).toEqual([{ type: "text", text: "No generator-built features on the open document." }]);
  });
});

describe("with the desktop app running (arguments)", () => {
  test("a call's arguments arrive upstream unchanged", async () => {
    // A page that answers every call with the script it was asked to run, which carries the
    // arguments the live server serialised into it.
    const echo = {
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async (code: string) => ({ ok: false, error: code }),
        capturePage: async () => ({ toPNG: () => Buffer.alloc(0) }),
      },
    } as unknown as BrowserWindow;
    const port = await listen(createLiveMcpHttpServer(() => echo));
    const client = await bridgeTo(urlOf(port));

    const res = await client.callTool({
      name: "run_generator",
      arguments: { generatorId: "MARKER-GEN", params: { width: 123.5 }, createOps: true },
    });

    const text = (res.content as { text: string }[])[0].text;
    expect(text).toContain('runGenerator("MARKER-GEN", {"width":123.5}, true)');
  });
});

describe("with the desktop app not running", () => {
  test("it lists one tool, and that tool says what to do", async () => {
    const url = urlOf(await freePort());
    const client = await bridgeTo(url);

    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name)).toEqual([NOT_RUNNING_TOOL]);
    expect(tools[0].description).toContain("npm run desktop:dev");
    expect(tools[0].description).toContain(String(url));
    expect(tools[0].description).toContain(notRunningMessage(url));
  });

  test("calling it reports the app is not running, as an error", async () => {
    const url = urlOf(await freePort());
    const client = await bridgeTo(url);

    const res = await client.callTool({ name: NOT_RUNNING_TOOL, arguments: {} });

    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0].text).toContain(notRunningMessage(url));
  });

  test("calling any real tool says the same, rather than failing opaquely", async () => {
    const url = urlOf(await freePort());
    const client = await bridgeTo(url);

    const res = await client.callTool({ name: "run_generator", arguments: { generatorId: "panel", params: {} } });

    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0].text).toContain(notRunningMessage(url));
  });

  test("once the app is up, calling the placeholder says so and announces the real tools", async () => {
    const port = await freePort();
    const client = await bridgeTo(urlOf(port));
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual([NOT_RUNNING_TOOL]);
    // The app starts AFTER the client has listed tools and cached the placeholder.
    const announced = vi.fn();
    client.setNotificationHandler(ToolListChangedNotificationSchema, announced);
    const server = createLiveMcpHttpServer(() => WINDOW);
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    onTestEnd(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    );

    const res = await client.callTool({ name: NOT_RUNNING_TOOL, arguments: {} });

    expect(res.isError).toBeFalsy();
    expect((res.content as { text: string }[])[0].text).toContain("running now");
    await vi.waitFor(() => expect(announced).toHaveBeenCalled(), { timeout: 3000 });
    expect((await client.listTools()).tools).toHaveLength(LIVE_TOOLS);
  });
});
