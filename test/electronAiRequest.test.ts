/**
 * The desktop shell's AI call (electron/aiRequest.ts, electron/aiKey.ts) and the
 * handlers that expose it (electron/main.ts). The key store runs against a mocked
 * `electron`, with a reversing cipher, so the test can see that the key never
 * lands in the file as plain text.
 */
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  AI_MAX_PROMPT_CHARS,
  AI_MODEL,
  anthropicBody,
  failureFor,
  isAiRequest,
  replyText,
} from "../electron/aiRequest";

const state = vi.hoisted(() => ({ dir: "", available: true }));

// A reversing "cipher": enough to keep the key out of the file's bytes, which is
// what the test checks. The real one is the OS's; that is exercised by hand.
vi.mock("electron", () => ({
  app: { getPath: () => state.dir },
  safeStorage: {
    isEncryptionAvailable: () => state.available,
    encryptString: (s: string) => Buffer.from([...s].reverse().join(""), "utf8"),
    decryptString: (b: Buffer) => [...b.toString("utf8")].reverse().join(""),
  },
}));

const here = dirname(fileURLToPath(import.meta.url));

describe("isAiRequest", () => {
  test("accepts a system and user prompt of text", () => {
    expect(isAiRequest({ system: "s", user: "u" })).toBe(true);
  });

  test("refuses anything else: not an object, a missing or empty half, or too large", () => {
    expect(isAiRequest(null)).toBe(false);
    expect(isAiRequest("text")).toBe(false);
    expect(isAiRequest({ system: "s" })).toBe(false);
    expect(isAiRequest({ system: "", user: "u" })).toBe(false);
    expect(isAiRequest({ system: 1, user: "u" })).toBe(false);
    expect(isAiRequest({ system: "s", user: "x".repeat(AI_MAX_PROMPT_CHARS) })).toBe(false);
  });
});

describe("anthropicBody", () => {
  test("pins the model and the token cap, whatever the page asked for", () => {
    const body = JSON.parse(anthropicBody({ system: "sys", user: "usr" })) as Record<string, unknown>;
    expect(body.model).toBe(AI_MODEL);
    expect(body.max_tokens).toBe(2000);
    expect(body.system).toBe("sys");
    expect(body.messages).toEqual([{ role: "user", content: "usr" }]);
  });
});

describe("replyText", () => {
  test("takes the first text block and ignores other kinds of block", () => {
    const json = {
      content: [
        { type: "tool_use", id: "x" },
        { type: "text", text: '{"operations":[]}' },
      ],
    };
    expect(replyText(json)).toBe('{"operations":[]}');
  });

  test("is null when there is no text block", () => {
    expect(replyText({ content: [] })).toBeNull();
    expect(replyText({})).toBeNull();
    expect(replyText(null)).toBeNull();
  });
});

describe("failureFor", () => {
  test("names each failure the page can explain", () => {
    expect(failureFor(401)).toBe("rejected-key");
    expect(failureFor(403)).toBe("rejected-key");
    expect(failureFor(429)).toBe("rate-limit");
    expect(failureFor(529)).toBe("overloaded");
    expect(failureFor(503)).toBe("server");
    expect(failureFor(400)).toBe("bad-request");
    expect(failureFor(413)).toBe("bad-request");
    expect(failureFor(404)).toBe("other");
  });
});

describe("the key store", () => {
  beforeEach(() => {
    state.dir = mkdtempSync(join(tmpdir(), "rcam-ai-"));
    state.available = true;
  });

  test("refuses anything that is not an Anthropic key, before storing it", async () => {
    const { saveAiKey } = await import("../electron/aiKey");
    await expect(saveAiKey("not-a-key")).rejects.toThrow(/does not look like/);
    await expect(saveAiKey("sk-ant-has a space")).rejects.toThrow(/does not look like/);
    expect(readdirSync(state.dir)).toEqual([]);
  });

  test("refuses to save where the OS cannot encrypt, with no plain-text fallback", async () => {
    const { saveAiKey, aiKeyStatus } = await import("../electron/aiKey");
    state.available = false;
    await expect(saveAiKey("sk-ant-abc123")).rejects.toThrow(/cannot store the key securely/);
    expect(aiKeyStatus()).toEqual({ available: false, configured: false });
    expect(readdirSync(state.dir)).toEqual([]);
  });

  test("saves encrypted, reads back, and clears", async () => {
    const { saveAiKey, loadAiKey, clearAiKey, aiKeyStatus } = await import("../electron/aiKey");
    const key = "sk-ant-test-0123456789";

    await saveAiKey(`  ${key}  `);

    const stored = readFileSync(join(state.dir, "ai-key.bin"));
    expect(stored.toString("utf8")).not.toContain(key);
    expect(aiKeyStatus()).toEqual({ available: true, configured: true });
    expect(await loadAiKey()).toBe(key);

    await clearAiKey();
    expect(aiKeyStatus().configured).toBe(false);
    expect(await loadAiKey()).toBeNull();
  });
});

describe("the AI handlers in main.ts", () => {
  test("every rcam:ai- handler checks that the sender is the app window", () => {
    const src = readFileSync(join(here, "..", "electron", "main.ts"), "utf8");
    const handlers = [...src.matchAll(/ipcMain\.handle\("rcam:ai-[a-z-]+"/g)];
    expect(handlers.length).toBeGreaterThanOrEqual(4);
    for (const m of handlers) {
      // The check comes first in each handler, so nothing runs before it.
      const window = src.slice(m.index!, m.index! + 220);
      expect(window, m[0]).toContain("fromApp(e)");
    }
  });
});
