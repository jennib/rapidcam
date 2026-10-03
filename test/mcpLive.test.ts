// @vitest-environment node
import { createServer, request } from "node:http";
import { connect as tcpConnect, Server as NetServer } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, expectTypeOf, test, vi } from "vitest";
import type { z } from "zod";
import { createLiveMcpHttpServer, formatPost, isLoopbackRequest, startLiveMcpServer } from "../electron/mcpLive";
import type * as E from "../electron/mcpLive";
import { formatPostResult } from "../mcp/formatPostResult";
import type { PostResult } from "../src/cam/postPrograms";
import type * as A from "../src/io/projectManager";
import { freePort, listen, onTestEnd } from "./support/loopback";

/**
 * The desktop app's live MCP server (`electron/mcpLive.ts`), driven without Electron: the
 * real HTTP server and a real SDK client over loopback, with a fake window whose
 * `executeJavaScript` actually EVALUATES the script the server generated, against a fake
 * `window.__app`. So a call is tested end to end — arguments serialised into the script, the
 * script run, its result formatted — short of a real page.
 *
 * Dev-only tooling (see electron/README.md), so nothing else in the suite exercises it.
 */

// --- harness -----------------------------------------------------------------------------

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as { __mcpPwned?: number }).__mcpPwned;
});

async function connectClient(port: number): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/`)));
  onTestEnd(() => client.close());
  return client;
}

/** Every `app.project.<name>` the server's scripts call — pinned against ProjectManager below. */
const PAGE_METHODS = [
  "createEntity",
  "importFromAgent",
  "listFeatures",
  "listGenerators",
  "liveUndoRedo",
  "postCurrentFile",
  "regenerateFeature",
  "runGenerator",
  "serializeCurrentFile",
] as const satisfies readonly (keyof A.ProjectManager)[];

type Answers = Partial<Record<(typeof PAGE_METHODS)[number], (...args: unknown[]) => unknown>>;

/** A `window.__app` whose `project` answers from `answers` and records what was called. */
function fakeApp(answers: Answers) {
  const calls: { method: string; args: unknown[] }[] = [];
  const project = new Proxy(
    {},
    {
      get: (_t, name) =>
        typeof name !== "string"
          ? undefined
          : (...args: unknown[]) => {
              calls.push({ method: name, args });
              const answer = (answers as Record<string, ((...a: unknown[]) => unknown) | undefined>)[name];
              if (!answer) throw new Error(`fake app: no answer prepared for ${name}`);
              return answer(...args);
            },
    },
  );
  return { app: { project }, calls };
}

interface SceneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function fakeWindow(app: unknown, scene: SceneRect | null = { x: 10.4, y: 20.6, width: 800.2, height: 600.7 }) {
  const state = { rafCalls: 0 };
  const capturePage = vi.fn(async (_rect?: SceneRect) => ({ toPNG: () => Buffer.from("PNG-BYTES") }));
  const win = {
    isDestroyed: () => false,
    webContents: {
      // What Electron does: evaluate the source in the page and hand back the awaited result.
      executeJavaScript: async (code: string): Promise<unknown> => {
        const page = {
          window: { __app: app },
          document: {
            getElementById: (id: string) =>
              id === "scene" && scene ? { getBoundingClientRect: () => scene } : null,
          },
          requestAnimationFrame: (cb: () => void) => {
            state.rafCalls++;
            cb();
          },
        };
        return new Function("window", "document", "requestAnimationFrame", `return ${code};`)(
          page.window,
          page.document,
          page.requestAnimationFrame,
        );
      },
      capturePage,
    },
  };
  return { win: win as unknown as BrowserWindow, capturePage, state };
}

async function startLive(win: BrowserWindow | null) {
  const port = await listen(createLiveMcpHttpServer(() => win));
  return { port, client: await connectClient(port) };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as { type: string; text?: string; data?: string; mimeType?: string }[];
  return { isError: res.isError === true, content, text: content.map((c) => c.text ?? "").join("\n") };
}

/** One request, with full control of the headers a browser would (not) send. */
function rawRequest(
  port: number,
  opts: { headers?: Record<string, string>; setHost?: boolean; body?: unknown },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/",
        setHost: opts.setHost ?? true,
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    req.end(
      JSON.stringify(
        opts.body ?? { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "undo", arguments: {} } },
      ),
    );
  });
}

// --- the tool surface --------------------------------------------------------------------

const TOOLS = [
  "apply_edit",
  "create_entity",
  "get_open_document",
  "list_features",
  "list_generators",
  "post_gcode",
  "redo",
  "regenerate_feature",
  "run_generator",
  "screenshot_canvas",
  "undo",
];

describe("the tool surface", () => {
  test("lists the eleven tools the README documents", async () => {
    const { client } = await startLive(fakeWindow(fakeApp({}).app).win);

    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
  });

  test("the page methods the scripts call are exactly the ones this suite pins to ProjectManager", async () => {
    const { app, calls } = fakeApp({
      serializeCurrentFile: () => ({}),
      importFromAgent: () => ({ ok: true, name: "n", warnings: 0 }),
      postCurrentFile: () => ({ programs: [], warnings: [] }),
      listGenerators: () => [],
      listFeatures: () => [],
      runGenerator: () => ({ ok: false, error: "x" }),
      regenerateFeature: () => ({ ok: false, error: "x" }),
      createEntity: () => ({ ok: false, error: "x" }),
      liveUndoRedo: () => ({ ok: false, entityCount: 0 }),
    });
    const { client } = await startLive(fakeWindow(app).win);

    await call(client, "get_open_document");
    await call(client, "apply_edit", { content: "{}" });
    await call(client, "post_gcode");
    await call(client, "list_generators");
    await call(client, "list_features");
    await call(client, "run_generator", { generatorId: "panel", params: {} });
    await call(client, "regenerate_feature", { featureId: "f", params: {} });
    await call(client, "create_entity", { entity: { type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 } } });
    await call(client, "undo");
    await call(client, "redo");

    // The scripts are strings, so renaming a ProjectManager method breaks a tool without
    // failing the compiler. PAGE_METHODS is type-checked against ProjectManager's keys and
    // compared here with what the server really called.
    expect([...new Set(calls.map((c) => c.method))].sort()).toEqual([...PAGE_METHODS].sort());
  });
});

// --- arguments reach the page as data ----------------------------------------------------

/** A template placeholder inside a plain string — spelt in two pieces so the linter leaves it be. */
const TEMPLATE_SYNTAX = `$${"{1 + 1}"}`;

describe("arguments are serialised, never spliced into the script", () => {
  test("control: this harness really would run injected code", async () => {
    const { win } = fakeWindow(fakeApp({}).app);

    await win.webContents.executeJavaScript("(globalThis.__mcpPwned = 1)");

    expect((globalThis as { __mcpPwned?: number }).__mcpPwned).toBe(1);
  });

  test("run_generator: a hostile generatorId and param name arrive as plain strings", async () => {
    const hostileId = 'x", {}, false), (globalThis.__mcpPwned = 1), app.project.runGenerator("';
    const hostileKey = `we"ird\\key\`${TEMPLATE_SYNTAX}`;
    const { app, calls } = fakeApp({ runGenerator: () => ({ ok: false, error: "unknown generator" }) });
    const { client } = await startLive(fakeWindow(app).win);

    const res = await call(client, "run_generator", {
      generatorId: hostileId,
      params: { [hostileKey]: 1 },
      createOps: true,
    });

    expect(res.text).toBe("unknown generator");
    expect(calls).toEqual([{ method: "runGenerator", args: [hostileId, { [hostileKey]: 1 }, true] }]);
    expect((globalThis as { __mcpPwned?: number }).__mcpPwned).toBeUndefined();
  });

  test("apply_edit: a document full of quotes, backticks, template syntax and line separators survives", async () => {
    const nasty = `a"b\\c\`d${TEMPLATE_SYNTAX}\n\u2028\u2029</script>'`;
    const { app, calls } = fakeApp({ importFromAgent: () => ({ ok: true, name: "n", warnings: 0 }) });
    const { client } = await startLive(fakeWindow(app).win);

    await call(client, "apply_edit", { content: nasty });

    expect(calls).toEqual([{ method: "importFromAgent", args: [nasty] }]);
  });

  test("regenerate_feature and create_entity pass their arguments through unchanged", async () => {
    const { app, calls } = fakeApp({
      regenerateFeature: () => ({ ok: false, error: "x" }),
      createEntity: () => ({ ok: false, error: "x" }),
    });
    const { client } = await startLive(fakeWindow(app).win);

    await call(client, "regenerate_feature", { featureId: 'f"1', params: { width: 2.5 } });
    await call(client, "create_entity", {
      entity: { type: "polyline", points: [{ x: 0, y: 0 }, { x: 1, y: -2 }], closed: true },
    });

    expect(calls).toEqual([
      { method: "regenerateFeature", args: ['f"1', { width: 2.5 }] },
      {
        method: "createEntity",
        args: [{ type: "polyline", points: [{ x: 0, y: 0 }, { x: 1, y: -2 }], closed: true }],
      },
    ]);
  });
});

// --- what each tool says -----------------------------------------------------------------

describe("tools", () => {
  test("get_open_document returns the live document as JSON", async () => {
    const { app } = fakeApp({ serializeCurrentFile: () => ({ version: 3, entities: [] }) });
    const { client } = await startLive(fakeWindow(app).win);

    const res = await call(client, "get_open_document");

    expect(JSON.parse(res.text)).toEqual({ version: 3, entities: [] });
  });

  test("a build without window.__app says how to get one", async () => {
    const { client } = await startLive(fakeWindow(undefined).win);

    const res = await call(client, "get_open_document");

    expect(res.text).toContain("window.__app is not available");
    expect(res.text).toContain("npm run desktop:dev");
  });

  test("with no window open every tool says so instead of throwing", async () => {
    const { client } = await startLive(null);

    expect((await call(client, "get_open_document")).text).toContain("no RapidCAM window is open");
    expect((await call(client, "screenshot_canvas")).text).toBe("no RapidCAM window is open");
  });

  test("screenshot_canvas captures the canvas rectangle, after two animation frames", async () => {
    const { win, capturePage, state } = fakeWindow(fakeApp({}).app);
    const { client } = await startLive(win);

    const res = await call(client, "screenshot_canvas");

    // Two waits, not one: the app's redraw is itself requestAnimationFrame-debounced, and a
    // capture right behind several rapid edits raced it and caught a stale frame.
    expect(state.rafCalls).toBe(2);
    expect(capturePage).toHaveBeenCalledWith({ x: 10, y: 21, width: 800, height: 601 });
    expect(res.content).toEqual([
      { type: "image", data: Buffer.from("PNG-BYTES").toString("base64"), mimeType: "image/png" },
    ]);
  });

  test("screenshot_canvas falls back to the whole window when there is no canvas", async () => {
    const { win, capturePage } = fakeWindow(fakeApp({}).app, null);
    const { client } = await startLive(win);

    await call(client, "screenshot_canvas");

    expect(capturePage).toHaveBeenCalledWith(undefined);
  });

  test("apply_edit: applied, applied with warnings, declined, and refused for no reason given", async () => {
    let answer: unknown = { ok: true, name: "Bracket", warnings: 0 };
    const { app } = fakeApp({ importFromAgent: () => answer });
    const { client } = await startLive(fakeWindow(app).win);

    expect((await call(client, "apply_edit", { content: "{}" })).text).toBe(
      'Applied to the open window as "Bracket".',
    );
    answer = { ok: true, name: "Bracket", warnings: 3 };
    expect((await call(client, "apply_edit", { content: "{}" })).text).toContain("3 warning(s)");
    answer = { ok: false, report: "The user declined to replace the current design." };
    expect((await call(client, "apply_edit", { content: "{}" })).text).toBe(
      "The user declined to replace the current design.",
    );
    answer = { ok: false };
    expect((await call(client, "apply_edit", { content: "{}" })).text).toBe(
      "apply_edit failed for an unknown reason.",
    );
  });

  test("a page-side error comes back as text naming the tool, not as a crash", async () => {
    const { app } = fakeApp({
      postCurrentFile: () => {
        throw new Error("no CAM operations");
      },
    });
    const { client } = await startLive(fakeWindow(app).win);

    const res = await call(client, "post_gcode");

    expect(res.text).toBe("post_gcode failed: no CAM operations");
  });

  test("post_gcode formats warnings, lint findings and the program", async () => {
    const { app } = fakeApp({ postCurrentFile: () => POSTED });
    const { client } = await startLive(fakeWindow(app).win);

    const res = await call(client, "post_gcode");

    expect(res.text).toBe(formatPostResult(POSTED));
    expect(res.text).toContain("Warning · Rotary setup needed");
    expect(res.text).toContain("## part.nc (3 lines)");
    expect(res.text).toContain("Error [rapid-through-stock] Rapid move through the stock.");
    expect(res.text).toContain("pre-flight lint: clean");
  });

  test("list_generators and list_features", async () => {
    const generators = [{ id: "panel", name: "Panel", description: "d", placement: "centre", params: [] }];
    let features: unknown[] = [];
    const { app } = fakeApp({ listGenerators: () => generators, listFeatures: () => features });
    const { client } = await startLive(fakeWindow(app).win);

    expect(JSON.parse((await call(client, "list_generators")).text)).toEqual(generators);
    expect((await call(client, "list_features")).text).toBe("No generator-built features on the open document.");
    features = [{ id: "feat-1", generatorId: "panel", generatorName: "Panel", params: {}, entityCount: 1 }];
    expect(JSON.parse((await call(client, "list_features")).text)).toEqual(features);
  });

  test("run_generator reports what it inserted and any parameter it ignored", async () => {
    const { app } = fakeApp({
      runGenerator: () => ({
        ok: true,
        featureId: "feat-1",
        generatorId: "panel",
        entityCount: 4,
        operationCount: 2,
        params: { width: 120 },
        unknownParams: ["bogus"],
      }),
    });
    const { client } = await startLive(fakeWindow(app).win);

    const res = await call(client, "run_generator", { generatorId: "panel", params: { bogus: 1 } });

    expect(res.text).toBe(
      'Inserted feature feat-1 (panel): 4 entities, 2 CAM op(s). (ignored unrecognized param name(s): bogus)\nparams: {"width":120}',
    );
  });

  test("regenerate_feature reports the feature it updated", async () => {
    const { app } = fakeApp({
      regenerateFeature: () => ({ ok: true, featureId: "feat-1", params: { width: 200 }, entityCount: 4 }),
    });
    const { client } = await startLive(fakeWindow(app).win);

    const res = await call(client, "regenerate_feature", { featureId: "feat-1", params: { width: 200 } });

    expect(res.text).toBe('Regenerated feature feat-1: 4 entities.\nparams: {"width":200}');
  });

  test("create_entity reports the new entity's bounds", async () => {
    const { app } = fakeApp({
      createEntity: () => ({
        ok: true,
        entityId: "ent-1",
        type: "line",
        bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 5 } },
      }),
    });
    const { client } = await startLive(fakeWindow(app).win);

    const res = await call(client, "create_entity", {
      entity: { type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 5 } },
    });

    expect(res.text).toBe("Created line entity ent-1 — bounds (0.00, 0.00) to (10.00, 5.00) mm.");
  });

  test("create_entity refuses a zero radius and a one-point polyline before reaching the page", async () => {
    const { app, calls } = fakeApp({ createEntity: () => ({ ok: false, error: "reached the page" }) });
    const { client } = await startLive(fakeWindow(app).win);

    const circle = await call(client, "create_entity", {
      entity: { type: "circle", center: { x: 0, y: 0 }, radius: 0 },
    }).catch((e: Error) => ({ isError: true, text: e.message }));
    const polyline = await call(client, "create_entity", {
      entity: { type: "polyline", points: [{ x: 0, y: 0 }] },
    }).catch((e: Error) => ({ isError: true, text: e.message }));

    expect(circle.isError).toBe(true);
    expect(polyline.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  test("undo and redo say what happened, and pass their own direction", async () => {
    let answer: unknown = { ok: true, entityCount: 3 };
    const { app, calls } = fakeApp({ liveUndoRedo: () => answer });
    const { client } = await startLive(fakeWindow(app).win);

    expect((await call(client, "undo")).text).toBe("Undid the last change — 3 entities now on the document.");
    expect((await call(client, "redo")).text).toBe("Redid the last change — 3 entities now on the document.");
    answer = { ok: false, entityCount: 0 };
    expect((await call(client, "undo")).text).toBe("Nothing to undo.");
    expect((await call(client, "redo")).text).toBe("Nothing to redo.");
    expect(calls.map((c) => c.args[0])).toEqual(["undo", "redo", "undo", "redo"]);
  });
});

// --- who may talk to it ------------------------------------------------------------------

describe("only requests addressed to localhost are answered", () => {
  test.each([
    ["localhost", true],
    ["LOCALHOST", true],
    ["localhost:47823", true],
    ["127.0.0.1", true],
    ["127.0.0.1:47823", true],
    ["[::1]", true],
    ["[::1]:47823", true],
    ["evil.example", false],
    ["evil.example:47823", false],
    // A rebinding page's own name that merely CONTAINS a loopback name.
    ["localhost.evil.example", false],
    ["127.0.0.1.evil.example", false],
    ["evil.example.localhost.attacker.net", false],
    // `new URL` would read these as 127.0.0.1; the raw header is what is checked.
    ["evil.example@127.0.0.1", false],
    ["127.0.0.1@evil.example", false],
    ["localhost:abc", false],
    ["localhost:123456", false],
    ["localhost:", false],
    ["0.0.0.0", false],
    ["127.1", false],
    ["", false],
  ])("Host %j -> %s", (host, allowed) => {
    expect(isLoopbackRequest({ host })).toBe(allowed);
  });

  test("a request with no Host header is refused", () => {
    expect(isLoopbackRequest({})).toBe(false);
  });

  test.each([
    ["http://localhost:5173", true],
    ["http://127.0.0.1:47823", true],
    ["https://localhost", true],
    ["http://[::1]:3000", true],
    ["http://evil.example", false],
    ["http://localhost.evil.example", false],
    ["http://evil.example/http://localhost", false],
    ["null", false],
    ["file://", false],
    ["", false],
  ])("Origin %j -> %s", (origin, allowed) => {
    expect(isLoopbackRequest({ host: "127.0.0.1:47823", origin })).toBe(allowed);
  });

  test("no Origin at all is fine: the bridge and SDK clients do not send one", () => {
    expect(isLoopbackRequest({ host: "127.0.0.1:47823" })).toBe(true);
  });

  test("a refused request never reaches a tool; the same request to a loopback name does", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { app, calls } = fakeApp({ liveUndoRedo: () => ({ ok: true, entityCount: 1 }) });
    const { port } = await startLive(fakeWindow(app).win);

    const rebound = await rawRequest(port, { headers: { host: `evil.example:${port}` } });
    const fromAPage = await rawRequest(port, {
      headers: { host: `127.0.0.1:${port}`, origin: "http://evil.example" },
    });
    const noHost = await rawRequest(port, { setHost: false });

    expect([rebound.status, fromAPage.status]).toEqual([403, 403]);
    // Node answers an HTTP/1.1 request with no Host itself (400, `requireHostHeader`) before
    // our handler runs; `isLoopbackRequest({})` above is what covers our own branch for it.
    expect([400, 403]).toContain(noHost.status);
    expect(rebound.body).toContain("only answers requests addressed to localhost");
    expect(calls).toEqual([]);

    // Control: the identical call, addressed to loopback, is served and does reach the tool.
    const ok = await rawRequest(port, { headers: { host: `localhost:${port}` } });
    expect(ok.status).toBe(200);
    expect(ok.body).toContain("Undid the last change");
    expect(calls).toHaveLength(1);
  });

  test("a refusal is logged with the offending Host, quoted", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { port } = await startLive(fakeWindow(fakeApp({}).app).win);

    await rawRequest(port, { headers: { host: "evil.example" } });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Host "evil.example"'));
  });
});

// --- starting and stopping ---------------------------------------------------------------

describe("startLiveMcpServer", () => {
  test("a port that is already taken is logged, not thrown", async () => {
    const blocker = createServer();
    const port = await listen(blocker);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    const stop = startLiveMcpServer(() => null, port);

    // Without an 'error' listener this is an uncaught exception in Electron's main process.
    await vi.waitFor(() => expect(err).toHaveBeenCalled(), { timeout: 3000 });
    expect(String(err.mock.calls[0][0])).toContain(`port ${port} is already in use`);
    expect(String(err.mock.calls[0][0])).toContain("RAPIDCAM_MCP_PORT");
    await expect(stop()).resolves.toBeUndefined();
  });

  test("listens on the port it was given, on loopback only, and the stop function closes it", async () => {
    const port = await freePort();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // `http.Server#listen` is inherited from `net.Server`. No auth stands between this server
    // and its caller, so which interface it binds is the first line of defence.
    const bind = vi.spyOn(NetServer.prototype, "listen");
    const stop = startLiveMcpServer(() => null, port);
    expect(bind).toHaveBeenCalledWith(port, "127.0.0.1", expect.any(Function));
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining(`127.0.0.1:${port}/`)), {
      timeout: 3000,
    });
    const client = await connectClient(port);
    expect((await client.listTools()).tools).toHaveLength(TOOLS.length);

    await stop();

    await expect(
      new Promise((resolve, reject) => {
        const s = tcpConnect({ host: "127.0.0.1", port }, () => {
          s.destroy();
          resolve("connected");
        });
        s.on("error", reject);
      }),
    ).rejects.toThrow();
  });
});

// --- the two copies of what cannot be shared ---------------------------------------------

const POSTED: PostResult = {
  warnings: ["Rotary setup needed"],
  programs: [
    {
      name: "part.nc",
      gcode: "G21\nG0 Z5\nM2",
      lint: [
        { code: "rapid-through-stock", severity: "error", message: "Rapid move through the stock." },
        { code: "feed-high", severity: "warning", message: "Feed is high for this tool." },
      ],
    },
    { name: "partB.nc", gcode: "G21", lint: [] },
  ],
};

describe("what cannot be shared is pinned instead", () => {
  test("electron/mcpLive.ts's formatter and mcp/formatPostResult.ts's print the same text", () => {
    const text = formatPost(POSTED);

    expect(text).toBe(formatPostResult(POSTED));
    // Not vacuous: both could return "" and agree.
    expect(text).toContain("Warning · Rotary setup needed");
    expect(text).toContain("Error [rapid-through-stock] Rapid move through the stock.");
    expect(text).toContain("Warning [feed-high] Feed is high for this tool.");
    expect(text).toContain("pre-flight lint: clean");
    expect(text).toContain("```gcode\nG21\nG0 Z5\nM2\n```");
  });

  test("and they agree on the empty cases", () => {
    for (const post of [{ warnings: [], programs: [] }, { warnings: ["w"], programs: [] }]) {
      expect(formatPost(post)).toBe(formatPostResult(post));
    }
  });

  test("the electron mirrors of ProjectManager's result types are the same types", () => {
    // These fail in `tsc` (part of `npm run validate`), not at run time: `electron/` cannot
    // import from `src/` (its tsconfig's rootDir), so each type is written out twice.
    expectTypeOf<E.LiveGeneratorSummary>().toEqualTypeOf<A.LiveGeneratorSummary>();
    expectTypeOf<E.LiveFeatureSummary>().toEqualTypeOf<A.LiveFeatureSummary>();
    expectTypeOf<E.LiveGeneratorRunResult>().toEqualTypeOf<A.LiveGeneratorRunResult>();
    expectTypeOf<E.LiveFeatureRegenResult>().toEqualTypeOf<A.LiveFeatureRegenResult>();
    expectTypeOf<E.LiveUndoRedoResult>().toEqualTypeOf<A.LiveUndoRedoResult>();
    expectTypeOf<E.LiveCreateEntityResult>().toEqualTypeOf<A.LiveCreateEntityResult>();
    // The zod schema create_entity validates with, against the type ProjectManager accepts.
    expectTypeOf<z.output<typeof E.entitySpecSchema>>().toEqualTypeOf<A.LiveEntitySpec>();
  });

  test("the two deliberately looser mirrors still accept the real results", () => {
    expectTypeOf<Awaited<ReturnType<A.ProjectManager["importFromAgent"]>>>().toExtend<E.AgentImportResult>();
    expectTypeOf<PostResult>().toExtend<E.LivePostResult>();
  });
});
