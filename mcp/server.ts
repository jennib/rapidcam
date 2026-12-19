/**
 * RapidCAM MCP server — gives AI agents (Claude Code, Claude Desktop, any MCP
 * client) the full author → check → look loop over .rcam files:
 *
 *   get_format_guide   the complete authoring guide (docs/rcam-format-v3.md)
 *   list_examples      bundled golden example projects
 *   get_example        one example's .rcam JSON
 *   validate_rcam      schema + load + reference + constraint-solve checks
 *   post_gcode         generate machine program(s) + Apollo pre-flight lint
 *   render_preview     render the design to a PNG the agent can actually see
 *   read_share_link    decode a share link (File ▸ Copy Share Link) to .rcam JSON
 *   open_in_app        open a validated design in the user's browser (share link)
 *
 * Run it with `npm run mcp`, or hook it into Claude Code with:
 *   claude mcp add rapidcam -- npx tsx mcp/server.ts
 * (from this repo's directory — the server needs the repo's node_modules.)
 *
 * stdio discipline: stdout is the MCP protocol channel; anything the shared
 * core logs goes through console.warn/error (stderr) so nothing corrupts it.
 */

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { postRcamText, repoRoot, validateRcamText } from "../cli/core";
import type { RenderHost } from "../cli/render";
import { buildErrorReport } from "../src/io/aiCheck";
import { formatPostResult } from "./formatPostResult";

const server = new McpServer({ name: "rapidcam", version: "1.0.0" });

const contentArg = {
  content: z.string().describe("The complete .rcam file as a JSON string (format version 3)"),
};

function text(s: string): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: s }] };
}

server.registerTool(
  "get_format_guide",
  {
    description:
      "The complete .rcam v3 authoring guide (markdown): entity/constraint/dimension vocabulary, CAM operations, machine kinds, and gotchas. Read this before authoring a file.",
  },
  async () => text(readFileSync(join(repoRoot, "docs", "rcam-format-v3.md"), "utf8")),
);

server.registerTool(
  "list_examples",
  {
    description:
      "List the bundled golden example .rcam projects (schema-validated on every commit), in learning order from minimal geometry to full CAM, laser, and rotary jobs.",
  },
  async () => {
    const files = readdirSync(join(repoRoot, "examples"))
      .filter((f) => f.endsWith(".rcam"))
      .sort();
    return text(files.join("\n"));
  },
);

server.registerTool(
  "get_example",
  {
    description: "Fetch one bundled example project's .rcam JSON by filename.",
    inputSchema: { name: z.string().describe('Example filename, e.g. "mounting-plate-cam.rcam"') },
  },
  async ({ name }) => {
    const clean = basename(name); // no path escapes
    try {
      return text(readFileSync(join(repoRoot, "examples", clean), "utf8"));
    } catch {
      return text(`No such example "${clean}". Use list_examples for the available names.`);
    }
  },
);

server.registerTool(
  "validate_rcam",
  {
    description:
      "Check a .rcam file the way RapidCAM does on import: JSON, schema, loader, dangling references, constraint-solver convergence, and work-area bounds. Returns a fix-it report; run it after every authoring step.",
    inputSchema: contentArg,
  },
  async ({ content }) => {
    const result = validateRcamText(content);
    if (result.issues.length === 0) {
      return text("OK — the file passed schema, load, reference, and solver checks.");
    }
    return text(buildErrorReport(result));
  },
);

server.registerTool(
  "post_gcode",
  {
    description:
      "Generate the machine program(s) for a .rcam file with CAM operations — routed by machine kind (mill / laser / rotary wrap / double-sided flip) — and run the Apollo pre-flight lint (bounds, over-deep, rapid-through-stock, fast plunge, fixture collisions, tool changes) on each program.",
    inputSchema: contentArg,
  },
  async ({ content }) => {
    let post: ReturnType<typeof postRcamText>;
    try {
      post = postRcamText(content, "program");
    } catch (e) {
      return text(`post failed: ${(e as Error).message}`);
    }
    return text(formatPostResult(post));
  },
);

server.registerTool(
  "check_plugin",
  {
    description:
      "Check a RapidCAM plugin file (JavaScript that calls definePlugin once; guide: https://rapidcam.app/docs/plugins.md) exactly as the app's installer does, then insert each of its generators into a fresh design and report what it draws: parameters, notes, entity counts, suggested toolpaths. With includeRcam the design comes back as .rcam JSON, ready for validate_rcam, post_gcode or render_preview. A post-processor plugin (plugin API 2) is shown writing RapidCAM's test job; pass rcam to have each post write that design, with every program checked against RapidCAM's GRBL program move by move. A tool library importer (plugin API 3) reads toolsFileBase64 (named toolsFileName) and reports the checked tools and the skipped ones with reasons. A selection command (plugin API 4) runs on RapidCAM's test selection; pass rcam to run it on that design with every shape selected, and with includeRcam get the changed design back. Runs the plugin's code in this server's process WITHOUT a sandbox: only check code you wrote or would run yourself.",
    inputSchema: {
      source: z.string().describe("The plugin file's full JavaScript source"),
      generatorId: z.string().optional().describe("Only this generator (its id within the plugin)"),
      params: z.record(z.string(), z.number()).optional().describe("Parameter values instead of the defaults"),
      includeRcam: z.boolean().optional().describe("Also return the generated design as .rcam JSON"),
      rcam: z
        .string()
        .optional()
        .describe(
          "Post-processor plugins: a design (.rcam JSON) for each post to write. Every program is held to RapidCAM's GRBL program move by move, as an export is, and the findings are reported",
        ),
      toolsFileBase64: z
        .string()
        .optional()
        .describe("Tool importer plugins: the tool library file to read, base64-encoded (a .vtdb is binary)"),
      toolsFileName: z
        .string()
        .optional()
        .describe("Its file name, e.g. library.vtdb: the extension picks the importer"),
    },
  },
  async ({ source, generatorId, params, includeRcam, rcam, toolsFileBase64, toolsFileName }) => {
    const { checkPluginSource, formatPluginCheck } = await import("../cli/pluginCheck");
    const result = await checkPluginSource(source, {
      generatorId,
      params,
      ...(rcam !== undefined ? { rcam } : {}),
      ...(toolsFileBase64 !== undefined
        ? {
            toolsFile: {
              name: toolsFileName ?? "tools",
              bytes: new Uint8Array(Buffer.from(toolsFileBase64, "base64")),
            },
          }
        : {}),
    });
    const report = formatPluginCheck(result);
    if (!result.ok || !includeRcam) return text(report);
    // A commands-only plugin: the design its first command changed, not an empty generated one.
    const changed = result.generators.length === 0 ? result.commands.find((c) => c.design && "rcam" in c.design) : undefined;
    return text(`${report}\n\n${changed?.design && "rcam" in changed.design ? changed.design.rcam : result.rcam}`);
  },
);

/** One browser+dev-server pair, booted on first render and reused after. */
let renderHost: Promise<RenderHost> | null = null;

server.registerTool(
  "render_preview",
  {
    description:
      "Render a .rcam design to a PNG image exactly as RapidCAM draws it (geometry, dimensions, stock outline). Look at it to catch geometry that validates but is wrong. First call boots a headless browser (~10 s); later calls are fast.",
    inputSchema: contentArg,
  },
  async ({ content }) => {
    renderHost ??= import("../cli/render").then((m) => m.startRenderHost());
    let host: RenderHost;
    try {
      host = await renderHost;
    } catch (e) {
      renderHost = null; // let a later call retry the boot
      return text(`could not start the render host: ${(e as Error).message}`);
    }
    try {
      const png = await host.render(content);
      return {
        content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }],
      };
    } catch (e) {
      return text(`render failed: ${(e as Error).message}`);
    }
  },
);

server.registerTool(
  "read_share_link",
  {
    description:
      "Read a RapidCAM design from a share link. To modify the user's current design, ask them to use File ▸ Copy Share Link and paste the link to you; then author changes, validate_rcam, and hand back with open_in_app. Returns the design's complete .rcam JSON.",
    inputSchema: {
      url: z.string().describe("The share link (…#d=…) the user copied, or its d=… payload"),
    },
  },
  async ({ url }) => {
    try {
      const { decodeShareUrl } = await import("../cli/decode");
      return text(await decodeShareUrl(url));
    } catch (e) {
      return text(`could not read the share link: ${(e as Error).message}`);
    }
  },
);

server.registerTool(
  "open_in_app",
  {
    description:
      "Open a finished .rcam design in the user's default browser — RapidCAM loads it from a share-link URL (the design travels in the URL fragment and never touches a server). Validates first and refuses to open a design with errors. Use this as the final hand-off after validate_rcam and render_preview pass.",
    inputSchema: {
      ...contentArg,
      base: z
        .string()
        .optional()
        .describe(
          'App base URL. Default "https://rapidcam.app/"; use "http://localhost:5173/" against a local dev server.',
        ),
    },
  },
  async ({ content, base }) => {
    const result = validateRcamText(content);
    if (!result.ok) {
      return text(`refusing to open an invalid design:\n\n${buildErrorReport(result)}`);
    }
    try {
      const { buildOpenUrl, launchBrowser } = await import("../cli/open");
      const url = await buildOpenUrl(content, base);
      launchBrowser(url);
      const warn = result.issues.length
        ? ` ${result.issues.length} warning(s) noted — validate_rcam has details.`
        : "";
      return text(
        `Opened in the user's browser (${url.length}-char share link; design stays client-side).${warn}`,
      );
    } catch (e) {
      return text(`open failed: ${(e as Error).message}`);
    }
  },
);

/**
 * A stdio server's life is its PEER's life, and nothing here used to say so.
 *
 * `server.connect()` resolves and `main()` returns, but the process stays up on
 * the open stdin handle forever. When the client goes away — or when the server
 * is started by hand from a shell that later closes, which is how it usually
 * happens here — nothing tells it to leave. One such orphan was found holding
 * **165% of a core after 24 hours**, stealing enough machine to time out three
 * 30-second tests while CI on the same commit was green. See
 * `scripts/doctor.ts`, which exists to catch that class from the outside; this
 * is the same bug fixed at the source.
 *
 * `process.exit(0)` and not a graceful drain: by the time the peer is gone
 * there is no one left to answer, and an orphan that lingers politely is the
 * exact failure being fixed.
 */
function installShutdown(transport: StdioServerTransport): void {
  let leaving = false;
  const leave = (why: string): void => {
    if (leaving) return; // stdin end + close both fire; say it once.
    leaving = true;
    console.error(`[rcam-mcp] ${why} — exiting`);
    process.exit(0);
  };

  // The peer closed the pipe, or died and took it with them.
  process.stdin.on("end", () => leave("stdin ended"));
  process.stdin.on("close", () => leave("stdin closed"));
  process.stdin.on("error", (e) => leave(`stdin error: ${e.message}`));

  // The SDK noticed first (protocol-level close).
  transport.onclose = () => leave("transport closed");

  // Ctrl-C / a supervisor stopping us.
  process.on("SIGINT", () => leave("SIGINT"));
  process.on("SIGTERM", () => leave("SIGTERM"));
}

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  installShutdown(transport);
  console.error("[rcam-mcp] ready (stdio)");
}

main().catch((e) => {
  console.error("[rcam-mcp] fatal:", e);
  process.exit(1);
});
