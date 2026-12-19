/**
 * Messages between the app, the sandbox page (public/plugin-sandbox.html) and
 * the worker inside it. Types only — the page is plain JavaScript and the
 * worker runtime is bundled separately, so this file is the shared vocabulary.
 *
 * Everything arriving at the app from the sandbox is untrusted and is checked
 * again on arrival (definition.ts `checkManifest`, calls.ts `replayRun`).
 */

import type { PostEvent } from "../cam/postprocessors/dialect";
import type { SketchInputs } from "../generators/sketch";
import type { RunResult } from "./calls";
import type { PluginManifest } from "./definition";
import type { CommandRunResult, Selection } from "./selectionData";

/** What a post run gives back: the program's lines, or why there are none. */
export type PostRunResult = { ok: true; lines: string[] } | { ok: false; message: string };

/** What a tool importer gives back: its records, UNCHECKED (cam/toolImportCheck.ts checks them). */
export type ToolsRunResult = { ok: true; tools: unknown } | { ok: false; message: string };

/** App → worker (relayed by the page). */
export type WorkerRequest =
  | {
      type: "run";
      id: number;
      generatorId: string;
      input: SketchInputs;
    }
  | {
      /** Print a GRBL program's events with one of the plugin's posts, hooks and all. */
      type: "post";
      id: number;
      postId: string;
      events: PostEvent[];
      postLabel: string;
    }
  | {
      /** Read a tool library file with one of the plugin's tool importers (API 3). */
      type: "readTools";
      id: number;
      importerId: string;
      bytes: Uint8Array;
      file: { name: string; size: number };
    }
  | {
      /** Run one of the plugin's selection commands (API 4) on a copy of the selection. */
      type: "command";
      id: number;
      commandId: string;
      selection: Selection;
      params: Record<string, number>;
    };

/** Worker → app (relayed by the page). */
export type WorkerReply =
  | { type: "defined"; manifest: PluginManifest }
  | { type: "defineError"; message: string }
  | { type: "result"; id: number; result: RunResult | PostRunResult | ToolsRunResult | CommandRunResult };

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
