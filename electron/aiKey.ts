/**
 * The user's Anthropic API key, held by the main process only.
 *
 * Encrypted with Electron's `safeStorage`, which uses the operating system's own
 * facility (DPAPI on Windows, the Keychain on macOS, a keyring on Linux). The
 * encrypted bytes live in the app's user-data folder. The page never reads the
 * key back: it can ask whether one is set, save one, remove one, or ask for a
 * suggestion, and the main process makes the call with the key itself.
 *
 * No plain-text fallback. Where the system cannot encrypt (some Linux setups
 * have no keyring), saving is refused and the page says so.
 */
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, safeStorage } from "electron";

/** Anthropic keys start with this. A paste of anything else is refused before it is stored. */
const KEY_PREFIX = "sk-ant-";
const MAX_KEY_CHARS = 300;

function keyPath(): string {
  return join(app.getPath("userData"), "ai-key.bin");
}

export interface AiKeyStatus {
  /** The OS can encrypt here. False means AI cannot be used on this computer. */
  available: boolean;
  /** A key is saved. Says nothing about whether it still works. */
  configured: boolean;
}

export function aiKeyStatus(): AiKeyStatus {
  return {
    available: safeStorage.isEncryptionAvailable(),
    configured: existsSync(keyPath()),
  };
}

export async function saveAiKey(key: string): Promise<void> {
  const trimmed = key.trim();
  if (
    !trimmed.startsWith(KEY_PREFIX) ||
    trimmed.length > MAX_KEY_CHARS ||
    /\s/.test(trimmed)
  ) {
    throw new Error("rcam: that does not look like an Anthropic key");
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("rcam: this computer cannot store the key securely");
  }
  await writeFile(keyPath(), safeStorage.encryptString(trimmed));
}

/** The saved key, or null when there is none or it cannot be decrypted here. */
export async function loadAiKey(): Promise<string | null> {
  if (!existsSync(keyPath()) || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return safeStorage.decryptString(await readFile(keyPath()));
  } catch {
    // Written by another user account, or the keyring was reset. Treat as absent.
    return null;
  }
}

export async function clearAiKey(): Promise<void> {
  await rm(keyPath(), { force: true });
}
