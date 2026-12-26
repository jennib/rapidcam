// @vitest-environment happy-dom
/**
 * The Finger Joint form changes the picked joint, or, with none picked, only the next
 * one to be made. Someone ticked "Allowance = project's joint clearance" over a drawing
 * with one joint in it: the box ticked, the field showed the new clearance, the joint
 * stayed as it was, and the parts were cut again with the old fit.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { defaultJointSettings } from "../src/model/fingerJoint";
import { FingerJointTool } from "../src/tools/fingerJointTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";

let tool: FingerJointTool;

function open(joints: number) {
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockThickness = 6;
  doc.fitAllowance = 0.5;
  // A row of panels, 100 tall with 20 between them; joint n is on facing edges of 2n and 2n+1.
  const panels = [0, 1, 2, 3].map((i) => doc.add(new RectEntity({ x: i * 60, y: 0 }, { x: i * 60 + 40, y: 100 })));
  for (let n = 0; n < joints; n++)
    doc.fingerJoints.push({
      id: `fj${n}`,
      ...defaultJointSettings("mm", 6),
      allowance: 0.1,
      allowanceFromProject: false,
      a: { entityId: panels[2 * n].id, edgeKey: "mid_r" },
      b: { entityId: panels[2 * n + 1].id, edgeKey: "mid_l" },
    });
  doc.syncJoints();
  let undo = 0;
  const ctx = {
    doc,
    view: { scale: 1 },
    requestRender: () => {},
    pushHistory: () => {
      undo++;
    },
    notify: () => {},
    activateTool: () => {},
  } as unknown as ToolContext;
  const start = () => {
    tool = new FingerJointTool();
    tool.onActivate(ctx);
  };
  const click = (x: number, y: number) =>
    tool.onPointerDown({ button: 0, shiftKey: false, worldRaw: { x, y }, world: { x, y } } as ToolPointerEvent, ctx);
  return { doc, panels, ctx, start, click, undoSteps: () => undo };
}

const at = <T extends HTMLElement>(id: string) => document.querySelector(`[data-testid="${id}"]`) as T;
const status = () => at("fj-status").textContent ?? "";
const followProject = () => {
  const box = at<HTMLInputElement>("fj-from-project");
  box.checked = true;
  box.dispatchEvent(new Event("change"));
};

beforeEach(() => localStorage.clear());
afterEach(() => tool.onDeactivate());

describe("which joint the form changes", () => {
  it("the only joint is picked when the tool opens, so the form changes it", () => {
    const { doc, start, undoSteps } = open(1);
    start();
    expect(status()).toMatch(/^1 joint selected/);
    // It shows that joint, not what the form last held, and opening it is no edit.
    expect(at<HTMLInputElement>("fj-from-project").checked).toBe(false);
    expect(at<HTMLInputElement>("fj-allowance").value).toBe("0.10");
    expect(undoSteps()).toBe(0);
    followProject();
    expect(doc.fingerJoints[0]).toMatchObject({ allowanceFromProject: true, allowance: 0.5 });
  });

  it("with several, none is picked, and it says that the settings are for the next one", () => {
    const { doc, start, click } = open(2);
    start();
    expect(status()).toContain("These settings are for the next joint. Click a joint to change it.");
    followProject();
    expect(doc.fingerJoints.map((j) => j.allowance)).toEqual([0.1, 0.1]);
    // Still said after a change, which is when it matters.
    expect(status()).toContain("next joint");
    click(160, 50);
    expect(status()).toMatch(/^1 joint selected/);
    followProject();
    expect(doc.fingerJoints.map((j) => j.allowance)).toEqual([0.1, 0.5]);
  });

  it("says it too when the only joint is let go", () => {
    const { ctx, start } = open(1);
    start();
    tool.onKeyDown({ key: "Escape" } as KeyboardEvent, ctx);
    expect(status()).toContain("next joint");
  });

  it("with no joint yet, there is only the first step", () => {
    const { start } = open(0);
    start();
    expect(status()).toBe("Click an edge to get the fingers.");
  });

  it("a joint that cannot be clicked is not picked either", () => {
    const { panels, start } = open(1);
    panels[0].locked = true;
    panels[1].locked = true;
    start();
    expect(status()).toContain("next joint");
  });

  it("a second joint is still two clicks away", () => {
    const { doc, start, click } = open(1);
    start();
    click(160, 50);
    expect(status()).toMatch(/^Now click the edge it joins/);
    click(180, 50);
    expect(doc.fingerJoints).toHaveLength(2);
    expect(doc.fingerJoints[0].allowance).toBe(0.1);
    // The new one has the form's own settings: following the project, for someone new to it.
    expect(doc.fingerJoints[1]).toMatchObject({ allowanceFromProject: true, allowance: 0.5 });
  });
});
