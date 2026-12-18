/**
 * Messages between the app, the sandbox page (public/plugin-sandbox.html) and
 * the worker inside it. Types only — the page is plain JavaScript and the
 * worker runtime is bundled separately, so this file is the shared vocabulary.
 *
 * Everything arriving at the app from the sandbox is untrusted and is checked
 * again on arrival (definition.ts `checkManifest`, calls.ts `replayRun`).
 */

import type { SketchInputs } from "../generators/sketch";
import type { RunResult } from "./calls";
import type { PluginManifest } from "./definition";

/** App → worker (relayed by the page). */
export type WorkerRequest = {
  type: "run";
  id: number;
  generatorId: string;
  input: SketchInputs;
};

/** Worker → app (relayed by the page). */
export type WorkerReply =
  | { type: "defined"; manifest: PluginManifest }
  | { type: "defineError"; message: string }
  | { type: "result"; id: number; result: RunResult };

/** App → page. */
export type HostToPage =
  | { rcam: "load"; slot: string; code: string }
  | { rcam: "post"; slot: string; data: WorkerRequest }
  | { rcam: "kill"; slot: string };

/** Page → app. */
export type PageToHost =
  | { rcam: "ready" }
  | { rcam: "msg"; slot: string; data: WorkerReply }
  /** The worker threw outside a run: a syntax error, or top-level code that failed. */
  | { rcam: "crash"; slot: string; message: string; line?: number };
