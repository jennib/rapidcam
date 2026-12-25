/**
 * Pre-flight for threads. Nearly all of it is about the cutter's life: a thread mill is
 * a small tooth on a thin neck, and a hole that is missing, too short or the wrong size
 * breaks it, where an end mill would only cut something wrong.
 *
 * Every message is said once for each toolpath, for the worst of its holes.
 */

import type { CADDocument } from "../model/document";
import type { LintFinding } from "./lint";
import { type ThreadPlan, type ThreadProblem, threadLowest } from "./thread";
import { isStarter, type ThreadHole, threadCutter, threadHoles, threadHoleSize } from "./threadOp";
import { type CAMOperation, resolveOpTool } from "./types";

/** A length to print, mm, without trailing zeros. */
const mm = (v: number): string => String(Math.round(v * 100) / 100);

/** Fewer turns than this and the screw pulls out long before it is tight. */
const FEWEST_TURNS = 3;

type Said = Omit<LintFinding, "entityIds" | "opId">;

function cannotCut(op: CAMOperation, problem: ThreadProblem, h: ThreadHole): Said {
  const c = threadCutter(op);
  const p = {
    name: op.name,
    hole: mm(h.hole),
    tool: mm(op.diameter),
    neck: mm(c.neckDiameter),
    pitch: mm(h.cut.pitch),
    right: mm(threadHoleSize(h.cut.diameter, h.cut.pitch)),
  };
  const severity = "error" as const;
  switch (problem) {
    case "bad-size":
      return {
        code: "thread-bad-size",
        severity,
        message: `"${p.name}" cuts nothing: a size is missing or cannot be right. Check the thread's diameter, pitch and depth, and the thread mill's diameter, neck and reach. The neck has to be thinner than the tooth.`,
        params: { name: p.name },
      };
    case "cutter-too-wide":
      return {
        code: "thread-cutter-too-wide",
        severity,
        message: `"${p.name}" cuts nothing: the thread mill is ${p.tool} mm across and does not go down a ${p.hole} mm hole. Use a narrower one. The hole for this thread is ${p.right} mm.`,
        params: { name: p.name, tool: p.tool, hole: p.hole, right: p.right },
      };
    case "hole-too-wide":
      return {
        code: "thread-hole-too-wide",
        severity,
        message: `"${p.name}" cuts nothing: a ${p.hole} mm hole is too wide for this thread, so there would be too little left to hold a screw. Make the hole ${p.right} mm.`,
        params: { name: p.name, hole: p.hole, right: p.right },
      };
    case "tip-too-wide":
      return {
        code: "thread-tip-too-wide",
        severity,
        message: `"${p.name}" cuts nothing: this thread mill's tooth is too blunt for a pitch of ${p.pitch} mm, and the screw would be loose. Use one with a sharper tip, and check the tip flat entered for it.`,
        params: { name: p.name, pitch: p.pitch },
      };
    case "neck-rubs":
      return {
        code: "thread-neck-rubs",
        severity,
        message: `"${p.name}" cuts nothing: the thread mill's ${p.neck} mm neck would rub on the ${p.hole} mm hole before the thread is deep enough. Use one with a longer tooth or a thinner neck.`,
        params: { name: p.name, neck: p.neck, hole: p.hole },
      };
    case "too-deep": {
      const need = mm(-threadLowest(h.cut, c));
      const reach = mm(c.reach);
      return {
        code: "thread-too-deep",
        severity,
        message: `"${p.name}" cuts nothing: the thread mill has to go ${need} mm down and reaches ${reach} mm. Make the thread shorter, or use one that reaches further.`,
        params: { name: p.name, need, reach },
      };
    }
  }
}

function aroundTheHole(op: CAMOperation, holes: (ThreadHole & { plan: ThreadPlan })[]): (Said & { ids: string[] })[] {
  const out: (Said & { ids: string[] })[] = [];
  const name = op.name;
  const none = holes.filter((h) => h.made === null);
  if (none.length > 0)
    out.push({
      code: "thread-no-hole",
      severity: "warning",
      message: `"${name}": no toolpath before this one makes the hole${none.length > 1 ? "s" : ""}. A thread mill cannot cut its own hole and would break. Add a Drill or a Profile (inside) above it in the list. If the hole is already in the part, this is fine.`,
      params: { name, count: none.length },
      ids: none.map((h) => h.id),
    });

  // The end of the tool goes below the thread, and does not cut.
  const short = holes.filter((h) => h.made !== null && -h.plan.lowest > h.made + 0.02);
  if (short.length > 0) {
    const need = mm(Math.max(...short.map((h) => -h.plan.lowest)));
    const made = mm(Math.min(...short.map((h) => h.made as number)));
    out.push({
      code: "thread-hole-short",
      severity: "error",
      message: `"${name}": the thread mill goes ${need} mm down, but the hole is only ${made} mm deep at its full width, so the end of the tool would hit the bottom. Make the hole deeper, also when it goes right through, or the thread shorter.`,
      params: { name, need, made },
      ids: short.map((h) => h.id),
    });
  }

  const tight = holes.filter((h) => h.hole < h.cut.diameter - 1.0825 * h.cut.pitch - 0.01);
  if (tight.length > 0) {
    const hole = mm(Math.min(...tight.map((h) => h.hole)));
    const right = mm(threadHoleSize(tight[0].cut.diameter, tight[0].cut.pitch));
    out.push({
      code: "thread-hole-small",
      severity: "warning",
      message: `"${name}": a ${hole} mm hole is smaller than the core of the screw, which will not go in. Make the hole ${right} mm.`,
      params: { name, hole, right },
      ids: tight.map((h) => h.id),
    });
  }

  const { depth, pitch } = holes[0].cut;
  if (depth < FEWEST_TURNS * pitch)
    out.push({
      code: "thread-few-turns",
      severity: "warning",
      message: `"${name}": only ${mm(depth / pitch)} turns of thread hold the screw, and it will pull out easily. Make the thread deeper if the material allows.`,
      params: { name, turns: mm(depth / pitch) },
      ids: holes.map((h) => h.id),
    });
  return out;
}

export function checkThreads(doc: CADDocument): LintFinding[] {
  if (doc.isLaser || doc.isTufting) return [];
  const out: LintFinding[] = [];
  const say = (raw: CAMOperation, f: Said, ids: string[] = raw.entityIds): void => {
    out.push({ ...f, entityIds: ids, opId: raw.id });
  };
  let any = false;
  let saidStarter = false;
  for (const raw of doc.operations) {
    const op = resolveOpTool(raw, doc.tools);
    if (op.type !== "thread") {
      // The knife names no real cutter; whatever type it carries is never loaded.
      if (op.toolType === "thread-mill" && op.type !== "drag-knife")
        say(raw, {
          code: "thread-mill-other-toolpath",
          severity: "error",
          message: `"${op.name}" uses a thread mill. It has one small tooth on a thin neck and only cuts threads. Choose another tool for this toolpath.`,
          params: { name: op.name },
        });
      continue;
    }
    any = true;
    if (doc.isRotary) {
      say(raw, {
        code: "thread-on-rotary",
        severity: "error",
        message: `"${op.name}" cuts nothing: threads can only be cut in flat stock, not in a cylinder.`,
        params: { name: op.name },
      });
      continue;
    }
    if (op.toolType !== "thread-mill") {
      say(raw, {
        code: "thread-needs-thread-mill",
        severity: "error",
        message: `"${op.name}" cuts nothing: a thread needs a thread mill. Choose one as this toolpath's tool.`,
        params: { name: op.name },
      });
      continue;
    }
    if (!saidStarter && isStarter(raw, op)) {
      saidStarter = true;
      const p = { tool: mm(op.diameter), neck: mm(op.neckDiameter ?? 0), reach: mm(op.reach ?? 0) };
      say(raw, {
        code: "thread-starter-tool",
        severity: "warning",
        message: `"${op.name}" still uses the example thread mill: ${p.tool} mm across, a ${p.neck} mm neck, reaching ${p.reach} mm. Put in the numbers of the one you have. If they are wrong, it can break.`,
        params: { name: op.name, ...p },
      });
    }
    const holes = threadHoles(doc, raw);
    const bad = new Map<ThreadProblem, ThreadHole[]>();
    const good: (ThreadHole & { plan: ThreadPlan })[] = [];
    for (const h of holes) {
      if ("problem" in h.plan) bad.set(h.plan.problem, [...(bad.get(h.plan.problem) ?? []), h]);
      else good.push({ ...h, plan: h.plan });
    }
    for (const [problem, hs] of bad)
      say(
        raw,
        cannotCut(op, problem, hs[0]),
        hs.map((h) => h.id),
      );
    if (good.length > 0) for (const { ids, ...f } of aroundTheHole(op, good)) say(raw, f, ids);
  }
  if (any)
    out.push({
      code: "thread-untried",
      severity: "warning",
      message:
        "Cutting threads is new, and has not been tried on a real machine yet. Cut one in scrap first, and try the screw in it before you thread a part.",
    });
  return out;
}
