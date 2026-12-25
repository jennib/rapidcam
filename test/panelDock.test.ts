// @vitest-environment happy-dom
/**
 * Where the side panels sit: what is stored, what a damaged entry reads as, and that a
 * panel is moved and never rebuilt. Dragging, clamping and widths need a real layout:
 * e2e/panel-dock.e2e.ts.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import {
  DOCK_PANELS,
  MAX_COLUMN,
  MIN_COLUMN,
  PanelDock,
  type PanelDockDom,
  parsePanelLayout,
} from "../src/ui/panelDock";

const aside = (id: string) =>
  `<aside id="${id}"><div><b>title</b><button>fold</button></div><div><input></div></aside>`;

function build(): PanelDockDom {
  document.body.innerHTML = `
    <div id="left-dock"><div class="left-dock-column"></div></div>
    <div id="float-dock"></div>
    <div id="main-area"></div>
    <div id="right-panel"><button id="tab-draw" class="active"></button><button id="tab-cam"></button>
      <div id="draw"><div id="stock"></div>${DOCK_PANELS.slice(0, 3).map(aside).join("")}</div>
      <div id="cam">${DOCK_PANELS.slice(3).map(aside).join("")}</div>
    </div>`;
  for (const [a, b] of [["draw", "cam"], ["cam", "draw"]]) {
    document.getElementById(`tab-${a}`)!.addEventListener("click", () => {
      document.getElementById(`tab-${a}`)!.classList.add("active");
      document.getElementById(`tab-${b}`)!.classList.remove("active");
    });
  }
  const get = (sel: string) => document.querySelector<HTMLElement>(sel)!;
  return {
    rightPanel: get("#right-panel"),
    tabs: {
      draw: { button: get("#tab-draw"), content: get("#draw") },
      cam: { button: get("#tab-cam"), content: get("#cam") },
    },
    leftDock: get("#left-dock"),
    leftColumn: get(".left-dock-column"),
    floatLayer: get("#float-dock"),
    mainArea: get("#main-area"),
    panels: Object.fromEntries(DOCK_PANELS.map((id) => [id, get(`#${id}`)])) as PanelDockDom["panels"],
  };
}

const ids = (el: HTMLElement) => [...el.children].map((c) => c.id);

beforeEach(() => localStorage.clear());

describe("parsePanelLayout", () => {
  test("nothing stored: all on the right, at the usual width", () => {
    const l = parsePanelLayout(null);
    expect(l.rightWidth).toBe(MIN_COLUMN);
    expect(l.leftWidth).toBe(MIN_COLUMN);
    expect(DOCK_PANELS.map((id) => l.panels[id].place)).toEqual(DOCK_PANELS.map(() => "right"));
  });

  test.each(["{", "7", '"x"', "[]", '{"panels":null}', '{"panels":{"layersbar":null}}', '{"panels":{"layersbar":{"place":"moon"}}}'])(
    "%s reads as the default",
    (raw) => expect(parsePanelLayout(raw)).toEqual(parsePanelLayout(null)),
  );

  test("a width is held between the two ends, and a bad number is dropped", () => {
    expect(parsePanelLayout('{"rightWidth":20,"leftWidth":99999}')).toMatchObject({
      rightWidth: MIN_COLUMN,
      leftWidth: MAX_COLUMN,
    });
    const p = parsePanelLayout('{"panels":{"layersbar":{"place":"float","left":"9","top":12}}}').panels.layersbar;
    expect(p).toMatchObject({ place: "float", top: 12 });
    expect(p.left).toBeUndefined();
  });
});

describe("moving a panel", () => {
  test("it is the same element, with what was typed in it, and it keeps its order", () => {
    const dom = build();
    const dock = new PanelDock(dom);
    const el = dom.panels.variablesbar;
    el.querySelector("input")!.value = "w = 20";

    dock.move("variablesbar", "left");
    expect(dom.leftColumn.firstElementChild).toBe(el);
    expect(dom.leftDock.classList.contains("in-use")).toBe(true);
    dock.move("propertiesbar", "left");
    expect(ids(dom.leftColumn)).toEqual(["propertiesbar", "variablesbar"]);

    dock.move("variablesbar", "right");
    dock.move("propertiesbar", "right");
    // The stock card stays on top.
    expect(ids(dom.tabs.draw.content)).toEqual(["stock", "propertiesbar", "variablesbar", "layersbar"]);
    expect(dom.leftDock.classList.contains("in-use")).toBe(false);
    expect(el.querySelector("input")!.value).toBe("w = 20");
  });

  test("the next start puts it back where it was", () => {
    new PanelDock(build()).move("layersbar", "float");
    const dom = build();
    const dock = new PanelDock(dom);
    expect(dock.placeOf("layersbar")).toBe("float");
    expect(ids(dom.floatLayer)).toEqual(["layersbar"]);
    expect(ids(dom.tabs.draw.content)).toEqual(["stock", "propertiesbar", "variablesbar"]);
  });

  test("only a panel that is out offers to go back, and docking drops what floating set", () => {
    const dom = build();
    const dock = new PanelDock(dom);
    const el = dom.panels.layersbar;
    const back = el.querySelector<HTMLButtonElement>(".dock-back")!;
    expect(back.hidden).toBe(true);
    dock.move("layersbar", "float");
    expect(back.hidden).toBe(false);
    expect(el.style.left).not.toBe("");
    back.click();
    expect(dock.placeOf("layersbar")).toBe("right");
    expect(back.hidden).toBe(true);
    expect([el.style.left, el.style.top, el.style.width, el.style.height]).toEqual(["", "", "", ""]);
  });

  test("a tab goes with its last panel, the column with the last of all, and each comes back", () => {
    const dom = build();
    const dock = new PanelDock(dom);
    const { draw, cam } = dom.tabs;
    const state = () => ({
      draw: !draw.button.hidden,
      cam: !cam.button.hidden,
      open: cam.button.classList.contains("active") ? "cam" : "draw",
      column: !dom.rightPanel.classList.contains("unused"),
    });
    dock.move("propertiesbar", "left");
    dock.move("variablesbar", "float");
    expect(state()).toEqual({ draw: true, cam: true, open: "draw", column: true });
    dock.move("layersbar", "left");
    expect(state()).toEqual({ draw: false, cam: true, open: "cam", column: true });
    dock.move("settingsbar", "left");
    dock.move("cambar", "float");
    expect(state()).toMatchObject({ draw: false, cam: false, column: false });
    // Each goes back to the tab it belongs to, which comes forward.
    dock.move("variablesbar", "right");
    expect(state()).toEqual({ draw: true, cam: false, open: "draw", column: true });
    dock.move("cambar", "right");
    expect(state()).toEqual({ draw: true, cam: true, open: "cam", column: true });
    expect(ids(cam.content)).toEqual(["cambar"]);
  });

  test("storage that refuses still moves the panel", () => {
    const dom = build();
    const dock = new PanelDock(dom);
    const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw new Error("full");
        },
      },
    });
    try {
      dock.move("layersbar", "left");
    } finally {
      Object.defineProperty(globalThis, "localStorage", real);
    }
    expect(ids(dom.leftColumn)).toEqual(["layersbar"]);
    expect(localStorage.getItem(StorageKeys.panelLayout)).toBeNull();
  });
});
