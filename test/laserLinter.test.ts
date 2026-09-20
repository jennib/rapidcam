import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity, CircleEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";
import { lintLaserJob } from "../src/cam/laser/laserLinter";
import { laserToolpathPreview } from "../src/cam/laser/laserGeometry";
import { getLaserPost, laserPostOptions } from "../src/cam/laserposts";
import { isBinaryLaserPost } from "../src/cam/laserposts/base";

const BASE_OP: CAMOperation = {
  id: "op1",
  name: "test",
  type: "profile",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3,
  stepover: 0.4,
  feedrate: 1200,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: 0,
  stepdown: 1,
  laserPower: 50,
  laserPasses: 1,
};

describe("laserLinter and laserToolpathPreview", () => {
  it("warns when toolpath cuts outside machine bed", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.machineKind = "laser";
    doc.origin = { x: "left", y: "front", z: "top" };

    const r = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 150 }, "R1"));
    const op: CAMOperation = {
      ...BASE_OP,
      entityIds: [r.id],
    };

    // Bed is only 80x80, but rect reaches 150x150
    const findings = lintLaserJob(doc, [op], {
      bed: { width: 80, height: 80 },
    });

    expect(findings.some((f) => f.code === "laser-bed-overtravel" && f.severity === "error")).toBe(true);
  });

  it("warns when circle toolpath cuts outside machine bed", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.machineKind = "laser";
    doc.origin = { x: "left", y: "front", z: "top" };

    const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 45, "C1"));
    const op: CAMOperation = {
      ...BASE_OP,
      entityIds: [c.id],
    };

    // Bed is 80x80; circle reaches x=95, y=95
    const findings = lintLaserJob(doc, [op], {
      bed: { width: 80, height: 80 },
    });

    expect(findings.some((f) => f.code === "laser-bed-overtravel" && f.severity === "error")).toBe(true);
  });

  it("warns when laser power is 0%", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = "laser";

    const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 20, "C1"));
    const op: CAMOperation = {
      ...BASE_OP,
      entityIds: [c.id],
      laserPower: 0,
    };

    const findings = lintLaserJob(doc, [op]);
    expect(findings.some((f) => f.code === "laser-zero-power" && f.severity === "warning")).toBe(true);
  });

  it("reports error when feedrate is <= 0", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = "laser";

    const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 20, "C1"));
    const op: CAMOperation = {
      ...BASE_OP,
      entityIds: [c.id],
      feedrate: 0,
    };

    const findings = lintLaserJob(doc, [op]);
    expect(findings.some((f) => f.code === "laser-zero-feed" && f.severity === "error")).toBe(true);
  });

  it("generates geometric toolpath preview and time estimate without G-code", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = "laser";
    doc.origin = { x: "left", y: "front", z: "top" };

    const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 50, y: 50 }, "R1"));
    const op: CAMOperation = {
      ...BASE_OP,
      entityIds: [r.id],
      feedrate: 600, // 10 mm/s
      laserPasses: 2,
    };

    const preview = laserToolpathPreview(doc, [op]);
    expect(preview.segments.length).toBeGreaterThan(0);
    expect(preview.bounds).not.toBeNull();
    expect(preview.cutSeconds).toBeGreaterThan(0);
    expect(preview.totalSeconds).toBeGreaterThan(preview.cutSeconds);
  });

  it("registers Ruida as experimental binary post-processor", () => {
    const post = getLaserPost("ruida");
    expect(post).toBeDefined();
    expect(isBinaryLaserPost(post)).toBe(true);
    expect(post.isExperimental).toBe(true);
    if (isBinaryLaserPost(post)) {
      expect(post.extension).toBe("rd");
      expect(post.mimeType).toBe("application/octet-stream");
    }

    const options = laserPostOptions();
    const ruidaOpt = options.find(([id]) => id === "ruida");
    expect(ruidaOpt).toBeDefined();
    expect(ruidaOpt![1]).toContain("EXPERIMENTAL");
  });
});
