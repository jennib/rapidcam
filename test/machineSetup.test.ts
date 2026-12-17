// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { laserPostOptions } from "../src/cam/laserposts";
import {
  controllerShortName,
  DEFAULT_MILL_POST,
  MILL_CONTROLLERS,
} from "../src/cam/postprocessors/controllers";
import type { CAMOperation } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import {
  getHasToolChanger,
  getPostFor,
  isPostAssumed,
  isToolChangerAssumed,
  setHasToolChanger,
  setPostFor,
} from "../src/core/prefs";
import { StorageKeys } from "../src/core/storageKeys";
import { CADDocument } from "../src/model/document";
import { BezierEntity, CircleEntity } from "../src/model/entities";
import type { CamExportService } from "../src/ui/camBar/camExportService";
import { requireMachineSetup } from "../src/ui/machineSetupDialog";
import { closeAllModals } from "../src/ui/modal";

/**
 * The controller used to be a silent default (LinuxCNC), named nowhere a person would
 * look, so a GRBL machine was sent `G5` splines it stops on. Four things now stand
 * between a program and the wrong controller, and each is driven here:
 *
 *  1. the default is GRBL, whose output every controller here runs;
 *  2. the first export asks, on every path out, and backing out stops it;
 *  3. the export preview names the controller and can change it;
 *  4. a LinuxCNC program sent to a GRBL sender is stopped and offered the switch.
 *
 * Each has its control: the case where nothing should be asked, which must go straight
 * through.
 */

const { posted, sent, delivered, sender } = vi.hoisted(() => ({
  /** The post each generated program was written with. */
  posted: [] as string[],
  /** Each time the sender dialog opened. */
  sent: [] as string[],
  /** Each program that reached the gSender stand-in. */
  delivered: [] as string[],
  /** Which destination the sender dialog stand-in picks. */
  sender: { app: "gSender" },
}));
vi.mock("../src/ui/busy", () => ({
  busyOn: () => {},
  busyOff: () => {},
  nextPaint: async () => {},
}));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/ui/senderDialog", () => ({
  showSenderDialog: (cb: (app: string) => void) => {
    sent.push("dialog");
    cb(sender.app);
  },
}));
vi.mock("../src/io/gsender", () => ({
  sendToGsender: async (_url: string, _name: string, gcode: string) => {
    delivered.push(gcode);
    return { ok: true };
  },
}));
vi.mock("../src/io/geditor", () => ({
  GEDITOR_URL: "https://editor.example",
  openInGeditor: async (_name: string, gcode: string) => {
    delivered.push(gcode);
    return { ok: true };
  },
}));
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  return {
    generateGCodeInWorker: async (
      doc: CADDocument,
      ops: CAMOperation[],
      opts: { postProcessor?: string },
    ) => {
      posted.push(opts.postProcessor ?? "(none)");
      return gcode.generateGCode(ops, doc, opts);
    },
    generateRotaryProgramInWorker: async () => {
      throw new Error("not in this test");
    },
    generateFlipProgramsInWorker: async () => {
      throw new Error("not in this test");
    },
    generateInlayProgramsInWorker: async () => {
      throw new Error("not in this test");
    },
  };
});

const OP = {
  id: "op0",
  name: "profile",
  type: "profile",
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 6,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -2,
  stepdown: 2,
  stepover: 0.4,
} as const;

function oneOpDoc(kind: "mill" | "laser" | "tufting" = "mill"): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 });
  doc.stockThickness = 10;
  doc.machineKind = kind;
  const id = doc.add(new CircleEntity({ x: 50, y: 50 }, 25)).id;
  doc.operations = [{ ...OP, entityIds: [id] } as unknown as CAMOperation];
  return doc;
}

async function service(doc = oneOpDoc()): Promise<CamExportService> {
  const { CamExportService } = await import("../src/ui/camBar/camExportService");
  return new CamExportService({ doc });
}

const question = () => document.querySelector<HTMLElement>(".machine-setup-dialog");
const radios = (name: string) =>
  [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];
const pick = (name: string, value: string): void => {
  const r = radios(name).find((x) => x.value === value)!;
  r.checked = true;
  r.dispatchEvent(new Event("change"));
};
const continueBtn = () => question()!.querySelector<HTMLButtonElement>(".tp-apply-btn")!;
const cancelBtn = () =>
  question()!.querySelector<HTMLButtonElement>(".tp-dialog-footer .btn:not(.tp-apply-btn)")!;
const footerButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".tp-dialog-footer button")].find(
    (b) => b.textContent === label,
  );

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
  localStorage.clear();
  posted.length = 0;
  sent.length = 0;
  delivered.length = 0;
  sender.app = "gSender";
});

describe("1. the default controller is GRBL", () => {
  it("a profile that was never set up posts GRBL, for a mill", () => {
    expect(isPostAssumed("mill")).toBe(true);
    expect(getPostFor("mill")).toBe("grbl");
    expect(DEFAULT_MILL_POST).toBe("grbl");
  });

  // The CLI and the desktop MCP server pass no post at all; they get the default too.
  // A curve is the one place the two dialects differ, so it is what is posted.
  const curve = (): CADDocument => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.stockThickness = 10;
    const id = doc.add(
      new BezierEntity({ x: 10, y: 10 }, { x: 30, y: 60 }, { x: 70, y: 60 }, { x: 90, y: 10 }),
    ).id;
    doc.operations = [{ ...OP, type: "engrave", entityIds: [id] } as unknown as CAMOperation];
    return doc;
  };
  it("with no post given, a curve engraving is straight moves a GRBL controller runs, not G5", () => {
    const doc = curve();
    const g = generateGCode(doc.operations, doc, {});
    expect(g).toMatch(/^; Post-processor: grbl$/m);
    expect(g).not.toMatch(/^G5 /m);
  });
  it("control: the same curve asked for LinuxCNC is a G5 spline", () => {
    const doc = curve();
    expect(generateGCode(doc.operations, doc, { postProcessor: "linuxcnc" })).toMatch(/^G5 /m);
  });

  it("every controller either dropdown offers has a short name for the top bar", () => {
    const ids = [...MILL_CONTROLLERS.map((c) => c.id), ...laserPostOptions().map(([id]) => id)];
    for (const id of ids) expect(controllerShortName(id), id).not.toBe(id);
  });
});

/** Each way a program leaves through the export service, as its button calls it. */
const exits: [string, (svc: CamExportService) => Promise<void>, () => number][] = [
  ["Generate G-code (whole job)", (svc) => svc.generate(), () => posted.length],
  ["Export selected", (svc) => svc.exportSelected(new Set(["op0"])), () => posted.length],
  ["Export one toolpath", (svc) => svc.exportSingleOp(svc["doc"].operations[0], 0), () => posted.length],
  ["Send to machine", (svc) => svc.sendToMachine(), () => sent.length],
  ["Send selected", (svc) => svc.sendSelected(new Set(["op0"])), () => sent.length],
];

describe("2. the first export asks which controller, on every way out", () => {
  it.each(exits)("%s: Cancel stops it before any program is made, and stores nothing", async (_n, run, made) => {
    recordDisclaimerAccepted();
    const svc = await service();
    const done = run(svc);
    await vi.waitFor(() => expect(question()).not.toBeNull());
    expect(made()).toBe(0);

    cancelBtn().click();
    await done;
    expect(made()).toBe(0);
    expect(isPostAssumed("mill")).toBe(true);
    expect(isToolChangerAssumed()).toBe(true);
  });

  it.each(exits)("%s: answering stores both answers and carries on", async (_n, run, made) => {
    recordDisclaimerAccepted();
    const svc = await service();
    void run(svc);
    await vi.waitFor(() => expect(question()).not.toBeNull());

    pick("machine-setup-controller", "linuxcnc");
    pick("machine-setup-changer", "no");
    continueBtn().click();

    await vi.waitFor(() => expect(made()).toBeGreaterThan(0));
    expect(getPostFor("mill")).toBe("linuxcnc");
    expect(isPostAssumed("mill")).toBe(false);
    expect(getHasToolChanger()).toBe(false);
    expect(isToolChangerAssumed()).toBe(false);
  });

  it.each(exits)("%s: once answered, goes straight through (the control)", async (_n, run, made) => {
    recordDisclaimerAccepted();
    setPostFor("mill", "grbl");
    setHasToolChanger(true);
    const svc = await service();
    void run(svc);
    await vi.waitFor(() => expect(made()).toBeGreaterThan(0));
    expect(question()).toBeNull();
  });

  it("asks after the safety notice, never instead of it", async () => {
    const svc = await service();
    void svc.generate();
    await vi.waitFor(() =>
      expect(document.querySelector(".disclaimer-backdrop")).not.toBeNull(),
    );
    expect(question()).toBeNull();
  });

  it("GRBL is preselected, and Continue waits for the tool-changer answer", async () => {
    const answered = requireMachineSetup(oneOpDoc());
    const controller = radios("machine-setup-controller");
    expect(controller.map((r) => r.value)).toEqual(MILL_CONTROLLERS.map((c) => c.id));
    expect(controller.find((r) => r.checked)?.value).toBe("grbl");
    // Not preselected: a machine with a changer posted without one cuts with the old cutter.
    expect(radios("machine-setup-changer").some((r) => r.checked)).toBe(false);
    expect(continueBtn().disabled).toBe(true);

    pick("machine-setup-changer", "yes");
    expect(continueBtn().disabled).toBe(false);
    continueBtn().click();
    await expect(answered).resolves.toBe(true);
    expect(getPostFor("mill")).toBe("grbl");
    expect(getHasToolChanger()).toBe(true);
  });

  it("a tool changer answered earlier is preselected", async () => {
    setHasToolChanger(false);
    void requireMachineSetup(oneOpDoc());
    expect(radios("machine-setup-changer").find((r) => r.checked)?.value).toBe("no");
    expect(continueBtn().disabled).toBe(false);
  });

  it("a laser is asked for its own controller, with no tool-changer question", async () => {
    const answered = requireMachineSetup(oneOpDoc("laser"));
    const controller = radios("machine-setup-controller");
    expect(controller.map((r) => r.value)).toEqual(laserPostOptions().map(([id]) => id));
    expect(radios("machine-setup-changer")).toHaveLength(0);
    pick("machine-setup-controller", "marlin");
    continueBtn().click();
    await expect(answered).resolves.toBe(true);
    expect(getPostFor("laser")).toBe("marlin");
    // Mill and laser are separate machines: answering one does not answer the other.
    expect(isPostAssumed("mill")).toBe(true);
  });

  it("a tufting gun has no controller to ask about", async () => {
    await expect(requireMachineSetup(oneOpDoc("tufting"))).resolves.toBe(true);
    expect(question()).toBeNull();
  });

  it("an answer stored by Machine Settings counts (the control for a returning user)", async () => {
    localStorage.setItem(StorageKeys.postMill, "linuxcnc");
    await expect(requireMachineSetup(oneOpDoc())).resolves.toBe(true);
    expect(question()).toBeNull();
  });

  it("the desktop app's post_gcode refuses until answered, and puts the question up", async () => {
    recordDisclaimerAccepted();
    const { ProjectManager } = await import("../src/io/projectManager");
    const post = ProjectManager.prototype.postCurrentFile;
    await expect(post.call({ doc: oneOpDoc() } as never)).rejects.toThrow(/controller/);
    expect(question()).not.toBeNull();
  });
});

describe("3. the export preview names the controller, and can change it", () => {
  it("shows the stored controller; picking another writes the program again for it", async () => {
    recordDisclaimerAccepted();
    setPostFor("mill", "grbl");
    setHasToolChanger(true);
    const svc = await service();
    void svc.generate();

    const select = () => document.querySelector<HTMLSelectElement>("#export-controller");
    await vi.waitFor(() => expect(select()).not.toBeNull());
    expect(select()!.value).toBe("grbl");
    expect([...select()!.options].map((o) => o.value)).toEqual(MILL_CONTROLLERS.map((c) => c.id));
    expect(posted).toEqual(["grbl"]);

    select()!.value = "linuxcnc";
    select()!.dispatchEvent(new Event("change"));

    await vi.waitFor(() => expect(posted).toEqual(["grbl", "linuxcnc"]));
    await vi.waitFor(() => expect(select()?.value).toBe("linuxcnc"));
    expect(getPostFor("mill")).toBe("linuxcnc");
    // One preview, not a stack of them.
    expect(document.querySelectorAll("#export-controller")).toHaveLength(1);
  });

  it("a tufting job has no controller line", async () => {
    recordDisclaimerAccepted();
    const doc = oneOpDoc("tufting");
    doc.operations = [];
    // The line is decided before any program exists, so the head is what is tested.
    const { controllerHead } = await import("../src/ui/machineSetupDialog");
    expect(controllerHead(doc)).toBeNull();
    expect(controllerHead(oneOpDoc("laser"))).toBe("laser");
    expect(controllerHead(oneOpDoc("mill"))).toBe("mill");
  });
});

describe("4. a LinuxCNC program on its way to a GRBL sender", () => {
  const ready = (post: string): void => {
    recordDisclaimerAccepted();
    setPostFor("mill", post);
    setHasToolChanger(true);
  };
  const header = (g: string) => g.match(/^; Post-processor: (\S+)$/m)?.[1];

  it("Cancel stops the send, and changes nothing", async () => {
    ready("linuxcnc");
    const done = (await service()).sendToMachine();
    await vi.waitFor(() => expect(footerButton("Switch to GRBL and send")).toBeDefined());
    footerButton("Cancel")!.click();
    await done;
    expect(posted).toHaveLength(0);
    expect(delivered).toHaveLength(0);
    expect(getPostFor("mill")).toBe("linuxcnc");
  });

  it("Switch stores GRBL and sends a GRBL program", async () => {
    ready("linuxcnc");
    const done = (await service()).sendToMachine();
    await vi.waitFor(() => expect(footerButton("Switch to GRBL and send")).toBeDefined());
    footerButton("Switch to GRBL and send")!.click();
    await done;
    await vi.waitFor(() => expect(delivered.map(header)).toEqual(["grbl"]));
    expect(getPostFor("mill")).toBe("grbl");
  });

  it("Send as LinuxCNC sends it as it is, and keeps the setting", async () => {
    ready("linuxcnc");
    const done = (await service()).sendToMachine();
    await vi.waitFor(() => expect(footerButton("Send as LinuxCNC")).toBeDefined());
    footerButton("Send as LinuxCNC")!.click();
    await done;
    await vi.waitFor(() => expect(delivered.map(header)).toEqual(["linuxcnc"]));
    expect(getPostFor("mill")).toBe("linuxcnc");
  });

  it("control: a GRBL program goes straight to gSender", async () => {
    ready("grbl");
    await (await service()).sendToMachine();
    await vi.waitFor(() => expect(delivered.map(header)).toEqual(["grbl"]));
    expect(footerButton("Switch to GRBL and send")).toBeUndefined();
  });

  it("control: the G-code editor is not a machine, so it is never asked about", async () => {
    ready("linuxcnc");
    sender.app = "GEditor";
    await (await service()).sendToMachine();
    await vi.waitFor(() => expect(delivered.map(header)).toEqual(["linuxcnc"]));
    expect(footerButton("Switch to GRBL and send")).toBeUndefined();
  });
});
