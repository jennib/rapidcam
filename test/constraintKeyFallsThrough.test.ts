/**
 * With shapes selected, C, P, V, E, H and K are constraints. When the selection
 * can't take the constraint, the key was swallowed and nothing said so: draw a
 * pattern or trace a photo (which leaves shapes selected), press C for a circle,
 * and nothing happens. The v3 benchmark hit it in jobs 8 and 10.
 *
 * `App.onKeyDown` switches tool on a letter the active tool did not
 * preventDefault, so that flag is the whole contract here.
 */
import { describe, expect, it, vi } from "vitest";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, LineEntity } from "../src/model/entities";
import { SelectTool } from "../src/tools/selectTool";
import { TOOL_SHORTCUTS } from "../src/tools/shortcuts";
import type { ToolContext } from "../src/tools/tool";
import { Viewport } from "../src/view/viewport";

function press(key: string, ...ents: Entity[]) {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  for (const e of ents) {
    e.selected = true;
    doc.add(e);
  }
  const notify = vi.fn();
  const ctx = {
    doc,
    view: new Viewport(),
    requestRender() {},
    solve() {},
    pushHistory() {},
    currentDof: () => 8,
    notify,
    setHint() {},
    snap: new SnapEngine(),
  } as unknown as ToolContext;
  const preventDefault = vi.fn();
  new SelectTool().onKeyDown({ key, preventDefault } as unknown as KeyboardEvent, ctx);
  return { doc, notify, consumed: preventDefault.mock.calls.length > 0 };
}

const circles = () => [1, 2, 3].map((k) => new CircleEntity({ x: 30 * k, y: 40 }, 5));
const line = (y = 0) => new LineEntity({ x: 0, y }, { x: 50, y: y + 10 });

describe("a constraint key the selection can't use", () => {
  it.each(["c", "p", "e", "h"])("%s goes on to its own tool", (key) => {
    expect(TOOL_SHORTCUTS[key]).toBeTruthy(); // control: there is a tool behind it
    const { doc, notify, consumed } = press(key, ...circles());
    expect(consumed).toBe(false);
    expect(doc.constraints).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(["v", "k"])("%s has no other tool to go to, so it says why", (key) => {
    const { notify, consumed } = press(key, ...circles());
    expect(consumed).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatch(/line/i);
  });
});

describe("one it can use", () => {
  it.each([
    ["h", "horizontal", [line()]],
    ["v", "vertical", [line()]],
    ["p", "parallel", [line(), line(30)]],
    ["e", "equal", [line(), line(30)]],
  ] as [string, string, Entity[]][])("%s still constrains, and switches no tool", (key, type, ents) => {
    const { doc, consumed } = press(key, ...ents);
    expect(consumed).toBe(true);
    expect(doc.constraints.map((c) => c.type)).toEqual([type]);
  });
});
