/**
 * The parts of the desktop AI call that need no Electron and no network, so they
 * can be tested headless: what the page may ask for, how the request body is
 * built, what comes back, and how a failure is named. The main process makes the
 * one network call (see main.ts `rcam:ai-suggest`).
 *
 * Nothing here imports a package. The installer ships no `node_modules`, and
 * test/desktopShellImports.test.ts fails the build for any import the shell
 * reaches that the installer would leave out.
 */

export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";
/** The model the planner asks for. Pinned here, not chosen by the page. */
export const AI_MODEL = "claude-sonnet-5-5";
/** A plan is a short list of operations; a long reply is a sign the model went off-script. */
export const AI_MAX_TOKENS = 2000;
/** The largest prompt the page may send. Refused past this, never truncated. */
export const AI_MAX_PROMPT_CHARS = 120_000;
export const AI_TIMEOUT_MS = 60_000;

export interface AiRequest {
  system: string;
  user: string;
}

/** What the page gets back. The key itself is never in a reply. */
export type AiFailure =
  | "no-key"
  | "network"
  | "rejected-key"
  | "rate-limit"
  | "overloaded"
  | "server"
  | "bad-request"
  | "other";
export type AiReply = { ok: true; text: string } | { ok: false; reason: AiFailure };

/** Whether the page's request is the right shape and within the size cap. */
export function isAiRequest(body: unknown): body is AiRequest {
  if (typeof body !== "object" || body === null) return false;
  const { system, user } = body as Record<string, unknown>;
  if (typeof system !== "string" || typeof user !== "string") return false;
  if (system.length === 0 || user.length === 0) return false;
  return system.length + user.length <= AI_MAX_PROMPT_CHARS;
}

/** The JSON body for Anthropic's Messages API. The model and token cap are fixed here. */
export function anthropicBody(req: AiRequest): string {
  return JSON.stringify({
    model: AI_MODEL,
    max_tokens: AI_MAX_TOKENS,
    system: req.system,
    messages: [{ role: "user", content: req.user }],
  });
}

/** The text of the first text block in a Messages reply, or null when there is none. */
export function replyText(json: unknown): string | null {
  const content = (json as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const { type, text } = block as { type?: unknown; text?: unknown };
    if (type === "text" && typeof text === "string") return text;
  }
  return null;
}

/** Names a non-OK status. Never echoes the reply body, which can carry request detail. */
export function failureFor(status: number): AiFailure {
  if (status === 401 || status === 403) return "rejected-key";
  if (status === 429) return "rate-limit";
  if (status === 529) return "overloaded";
  if (status >= 500) return "server";
  if (status === 400 || status === 413) return "bad-request";
  return "other";
}
