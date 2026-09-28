/**
 * The desktop app's LIVE MCP surface — an experimental way to let an MCP
 * client (e.g. Claude Desktop, via `mcp/desktop-bridge.ts`) act on the
 * design actually open in this running window, instead of the headless
 * `.rcam` round-trip `mcp/server.ts` already gives an agent.
 *
 * Dev-only by construction: `main.ts` starts this only when
 * `!app.isPackaged`, so it never runs in a shipped installer. It is also
 * only USEFUL in a dev-mode build (`npm run desktop:dev`, not the normal
 * `npm run desktop`) — `window.__app` is stripped from production bundles
 * (see `src/main.ts`), and every tool here goes through it.
 *
 * Tools reach the page via `webContents.executeJavaScript`, the same
 * mechanism `cli/render.ts` and CDP-based verification already lean on: the
 * main process is trusted code, so this works regardless of the window's
 * sandbox/contextIsolation, and needs no new preload/contextBridge surface.
 *
 * Bound to 127.0.0.1 with no auth of its own — acceptable for a single-user
 * dev machine, NOT something to carry forward if this ever stops being
 * dev-only.
 */
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { BrowserWindow } from "electron";
import { z } from "zod";

export const LIVE_MCP_PORT = Number(process.env.RAPIDCAM_MCP_PORT) || 47823;

function text(s: string): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: s }] };
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (e) {
        reject(e as Error);
      }
    });
    req.on("error", reject);
  });
}

interface AgentImportResult {
  ok: boolean;
  name?: string;
  warnings?: number;
  report?: string;
}

/**
 * Shape of `ProjectManager.postCurrentFile`'s result — structurally, not by
 * importing `PostResult` from `src/cam/postPrograms.ts`. `desktop:build` runs
 * a real ahead-of-time `tsc` compile of this directory (`electron/tsconfig.json`,
 * `rootDir: "."`), unlike `mcp/server.ts`'s tsx-run scripts, so pulling in a
 * `src/` module here fails on `rootDir` before it even gets to running. Kept
 * in sync by hand with `mcp/formatPostResult.ts`'s formatting of the same
 * `PostResult` shape — the two can't share code, but they're both tiny.
 */
interface LivePostResult {
  programs: { name: string; gcode: string; lint: { severity: string; code: string; message: string }[] }[];
  warnings: string[];
}

function formatPost(post: LivePostResult): string {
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

/**
 * Structural mirrors of `ProjectManager`'s generator/feature methods' result
 * types (`src/io/projectManager.ts`), for the same `rootDir` reason as
 * {@link LivePostResult} above.
 */
interface LiveParamSpec {
  name: string;
  value: number;
  def: number;
  min?: number;
  max?: number;
  label?: string;
  int?: boolean;
  step?: number;
  unit?: "len";
  choices?: { value: number; label: string }[];
}

interface LiveGeneratorSummary {
  id: string;
  name: string;
  description: string;
  placement: "centre" | "stock";
  params: LiveParamSpec[];
}

interface LiveFeatureSummary {
  id: string;
  generatorId: string;
  generatorName: string | null;
  params: Record<string, number>;
  entityCount: number;
}

type LiveGeneratorRunResult =
  | {
      ok: true;
      featureId: string;
      generatorId: string;
      entityCount: number;
      operationCount: number;
      params: Record<string, number>;
      unknownParams?: string[];
    }
  | { ok: false; error: string };

type LiveFeatureRegenResult =
  | { ok: true; featureId: string; params: Record<string, number>; entityCount: number; unknownParams?: string[] }
  | { ok: false; error: string };

/**
 * Builds one MCP server with its tools registered. Called fresh per HTTP
 * request (see `startLiveMcpServer`) — the transport runs in STATELESS mode,
 * so nothing here may be shared across requests. That match matters: the
 * bridge (`mcp/desktop-bridge.ts`) opens a brand-new client connection for
 * every call it forwards, and each new client's `initialize` handshake fails
 * against a single stateful transport that already completed one. Stateless
 * mode has no such handshake state to collide on.
 */
function buildServer(getWindow: () => BrowserWindow | null): McpServer {
  const server = new McpServer({ name: "rapidcam-desktop-live", version: "1.0.0" });

  function activeWindow(): BrowserWindow {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error("no RapidCAM window is open");
    return win;
  }

  /** Run `expr` (an expression referencing `app`) in the page and await its result. */
  async function evalInApp<T>(expr: string): Promise<T> {
    const win = activeWindow();
    const result = await win.webContents.executeJavaScript(
      `(async () => {
        const app = window.__app;
        if (!app) throw new Error("window.__app is not available — launch with npm run desktop:dev, not npm run desktop");
        return (${expr});
      })()`,
    );
    return result as T;
  }

  server.registerTool(
    "get_open_document",
    {
      description:
        "Read the .rcam design currently open in the RapidCAM desktop window — the live session, not a file on disk.",
    },
    async () => {
      try {
        const file = await evalInApp<unknown>("app.project.serializeCurrentFile()");
        return text(JSON.stringify(file, null, 2));
      } catch (e) {
        return text(`could not read the open document: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "screenshot_canvas",
    {
      description:
        "Screenshot the drawing canvas exactly as it looks in the RapidCAM desktop window right now (current view, selection, preview) — not a fresh re-render.",
    },
    async () => {
      let win: BrowserWindow;
      try {
        win = activeWindow();
      } catch (e) {
        return text((e as Error).message);
      }
      const rect = await evalInApp<{ x: number; y: number; width: number; height: number } | null>(
        `(() => {
          const el = document.getElementById("scene");
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
        })()`,
      ).catch(() => null);
      const image = await win.webContents.capturePage(rect ?? undefined);
      return {
        content: [{ type: "image", data: image.toPNG().toString("base64"), mimeType: "image/png" }],
      };
    },
  );

  server.registerTool(
    "apply_edit",
    {
      description:
        "Replace the design open in the RapidCAM desktop window with a new .rcam JSON document. Runs the same schema/reference/solver check as pasting into the AI Assistant dialog — refuses instead of applying a design that fails the check. IMPORTANT: if the window already has a design open (get_open_document's entities is non-empty), this shows the user a confirm-and-replace dialog IN THE APP WINDOW and blocks until they click it — it can time out waiting on a human, which is not a failure. Ctrl+Z undoes an applied edit.",
      inputSchema: {
        content: z.string().describe("The complete .rcam file as a JSON string (format version 3)"),
      },
    },
    async ({ content }) => {
      try {
        const result = await evalInApp<AgentImportResult>(
          `app.project.importFromAgent(${JSON.stringify(content)})`,
        );
        if (!result.ok) return text(result.report ?? "apply_edit failed for an unknown reason.");
        const warn = result.warnings
          ? ` ${result.warnings} warning(s) — get_open_document and validate_rcam (mcp/server.ts) for detail.`
          : "";
        return text(`Applied to the open window as "${result.name}".${warn}`);
      } catch (e) {
        return text(`apply_edit failed: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "post_gcode",
    {
      description:
        "Generate the machine program(s) for the design open in the RapidCAM desktop window right now — same routing (rotary/flip/inlay/flat) and Apollo pre-flight lint as the app's own Export button, using the app's current machine-config prefs (bed, post processor, custom start/end). Fails if the open document has no CAM operations.",
    },
    async () => {
      try {
        const post = await evalInApp<LivePostResult>("app.project.postCurrentFile()");
        return text(formatPost(post));
      } catch (e) {
        return text(`post_gcode failed: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "list_generators",
    {
      description:
        "List RapidCAM's built-in parametric generators (box, gear, tray, box-joint panel, etc.) with their parameter schemas (name, default, min/max, unit, choices). Read this before run_generator to know valid generatorId/param names. Read-only.",
    },
    async () => {
      try {
        const gens = await evalInApp<LiveGeneratorSummary[]>("app.project.listGenerators()");
        return text(JSON.stringify(gens, null, 2));
      } catch (e) {
        return text(`list_generators failed: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "list_features",
    {
      description:
        "List the generator-built features on the design open right now (id, generator, current params) — what regenerate_feature can target. Read-only.",
    },
    async () => {
      try {
        const features = await evalInApp<LiveFeatureSummary[]>("app.project.listFeatures()");
        if (features.length === 0) return text("No generator-built features on the open document.");
        return text(JSON.stringify(features, null, 2));
      } catch (e) {
        return text(`list_features failed: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "run_generator",
    {
      description:
        "Insert a new parametric feature into the design open in the RapidCAM desktop window right now — visible live in the window as it happens. Purely additive (nothing pre-existing is touched), Ctrl+Z undoes it, no confirm dialog. Out-of-range params clamp rather than error; a param name the generator doesn't declare is silently ignored and reported back as unknownParams. Call list_generators first for valid generatorId/param names.",
      inputSchema: {
        generatorId: z.string().describe('Generator id from list_generators, e.g. "box".'),
        params: z
          .record(z.string(), z.number())
          .describe("Parameter overrides by name (see list_generators for names/ranges); {} uses every default."),
        createOps: z
          .boolean()
          .default(false)
          .describe("Also create the generator's suggested CAM operations. Defaults to false."),
      },
    },
    async ({ generatorId, params, createOps }) => {
      try {
        const result = await evalInApp<LiveGeneratorRunResult>(
          `app.project.runGenerator(${JSON.stringify(generatorId)}, ${JSON.stringify(params)}, ${JSON.stringify(createOps)})`,
        );
        if (!result.ok) return text(result.error);
        const unknown = result.unknownParams?.length
          ? ` (ignored unrecognized param name(s): ${result.unknownParams.join(", ")})`
          : "";
        return text(
          `Inserted feature ${result.featureId} (${result.generatorId}): ${result.entityCount} entities` +
            `${result.operationCount ? `, ${result.operationCount} CAM op(s)` : ""}.${unknown}\nparams: ${JSON.stringify(result.params)}`,
        );
      } catch (e) {
        return text(`run_generator failed: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "regenerate_feature",
    {
      description:
        "Re-run an existing generator-built feature with new parameter values, in place — visible live in the window as it happens. Same blast radius as the app's own Edit-feature dialog (one feature's geometry, not the whole document): Ctrl+Z undoes it, no confirm dialog. Call list_features first for a valid featureId.",
      inputSchema: {
        featureId: z.string().describe("Feature id from list_features."),
        params: z
          .record(z.string(), z.number())
          .describe("Parameter overrides by name — only the ones to change; the rest keep their current values."),
      },
    },
    async ({ featureId, params }) => {
      try {
        const result = await evalInApp<LiveFeatureRegenResult>(
          `app.project.regenerateFeature(${JSON.stringify(featureId)}, ${JSON.stringify(params)})`,
        );
        if (!result.ok) return text(result.error);
        const unknown = result.unknownParams?.length
          ? ` (ignored unrecognized param name(s): ${result.unknownParams.join(", ")})`
          : "";
        return text(
          `Regenerated feature ${result.featureId}: ${result.entityCount} entities.${unknown}\nparams: ${JSON.stringify(result.params)}`,
        );
      } catch (e) {
        return text(`regenerate_feature failed: ${(e as Error).message}`);
      }
    },
  );

  return server;
}

/** Starts the live MCP server; returns a function that shuts it down. */
export function startLiveMcpServer(getWindow: () => BrowserWindow | null): () => Promise<void> {
  const httpServer = createHttpServer((req, res) => {
    void (async () => {
      // A fresh server + stateless transport per request — see the comment
      // on `buildServer` for why sharing one across requests breaks.
      const server = buildServer(getWindow);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      try {
        await server.connect(transport);
        const body = req.method === "POST" ? await readJsonBody(req) : undefined;
        await transport.handleRequest(req, res, body);
      } catch (e) {
        console.error("[rcam-mcp-live] request failed:", e);
        if (!res.headersSent) res.writeHead(500).end();
      }
    })();
  });
  httpServer.listen(LIVE_MCP_PORT, "127.0.0.1", () => {
    console.log(
      `[rcam-mcp-live] listening on http://127.0.0.1:${LIVE_MCP_PORT}/ — register mcp/desktop-bridge.ts as an MCP server in Claude Desktop to reach it`,
    );
  });

  return async () => {
    httpServer.close();
  };
}
