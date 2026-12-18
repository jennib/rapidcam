/**
 * A plugin's generator, as the app's generator machinery sees it.
 *
 * Everything in generators/index.ts calls `gen.build(s)` synchronously, while a
 * plugin can only run in its sandbox, asynchronously. So a plugin generator's
 * `build` does not run the plugin: it REPLAYS a run recorded in the sandbox for
 * exactly `s.inputs` (calls.ts `replayRun`). {@link prepare} makes that run
 * happen; a `build` that comes first throws {@link GeneratorPending}, which the
 * synchronous paths handle (see `Generator.prepare`).
 *
 * Runs are cached by their inputs. A failed run is cached too, so `build` can
 * report the plugin's own message — but `prepare` always retries a failure, so
 * a timeout on a busy machine is not remembered forever.
 */

import { type Generator, GeneratorPending } from "../generators/index";
import type { Handle, Sketch, SketchInputs } from "../generators/sketch";
import { type RunResult, replayRun } from "./calls";
import { type GeneratorMeta, pluginGeneratorId } from "./definition";

/** A plugin's `build` failed, or broke a rule. The message is the plugin's. */
export class PluginRunError extends Error {}

/** Runs one of the plugin's generators in the sandbox. */
export type PluginRunner = (generatorId: string, inputs: SketchInputs) => Promise<RunResult>;

const CACHE_SIZE = 64;

/** The cache key for a run: inputs are equal exactly when this string is. */
export function runKey(inputs: SketchInputs): string {
  const params = Object.entries(inputs.params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const st = inputs.stock;
  return JSON.stringify([
    params,
    [st.x, st.y, st.width, st.height, st.thickness],
    inputs.displayUnit,
  ]);
}

export class PluginGenerator implements Generator {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly placement: "centre" | "stock";

  private readonly results = new Map<string, RunResult>();
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(
    readonly pluginId: string,
    readonly localId: string,
    meta: GeneratorMeta,
    private readonly runner: PluginRunner,
  ) {
    this.id = pluginGeneratorId(pluginId, localId);
    this.name = meta.name;
    this.description = meta.description;
    this.placement = meta.placement;
  }

  build(s: Sketch): Handle[] {
    const result = this.results.get(runKey(s.inputs));
    if (!result) throw new GeneratorPending(this.id);
    if (!result.ok) throw new PluginRunError(result.message);
    try {
      return replayRun(result.log, result.returned, s);
    } catch (e) {
      throw new PluginRunError((e as Error).message);
    }
  }

  prepare(inputs: SketchInputs): Promise<void> {
    const key = runKey(inputs);
    if (this.results.get(key)?.ok) return Promise.resolve();
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.runner(this.localId, inputs).then(
      (result) => this.remember(key, result),
      (e: unknown) =>
        this.remember(key, { ok: false, message: String((e as Error)?.message ?? e) }),
    );
    const done = p.finally(() => this.inflight.delete(key));
    this.inflight.set(key, done);
    return done;
  }

  /** Drop every recorded run — the plugin was replaced, so they may be wrong. */
  forget(): void {
    this.results.clear();
  }

  private remember(key: string, result: RunResult): void {
    this.results.delete(key);
    this.results.set(key, result);
    while (this.results.size > CACHE_SIZE) {
      const oldest = this.results.keys().next().value;
      if (oldest === undefined) break;
      this.results.delete(oldest);
    }
  }
}
