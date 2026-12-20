/**
 * Edit… on a generated feature: an operation the generator suggested follows
 * the generator's new value — unless the user has changed it.
 *
 * Found inserting a Finger-Joint Box at 17.6 mm (groove pocket −8.8) and
 * editing it to 12.1 mm: the walls and grooves redrew for 12.1, and the groove
 * pocket stayed −8.8 — three quarters of the way through the new ply instead of
 * half. Suggested ops were built once on insert and never looked at again.
 */
import { describe, expect, it } from "vitest";
import { box } from "../src/generators/box";
import { regenerateFeature, runGenerator } from "../src/generators/index";
import { CADDocument } from "../src/model/document";

function insertBox(thickness: number) {
  const doc = new CADDocument({ width: 1000, height: 1000 });
  doc.stockThickness = thickness;
  const { feature } = runGenerator(doc, box, { thickness }, { createOps: true });
  const groove = () => doc.operations.find((o) => o.type === "pocket")!;
  const panels = () => doc.operations.find((o) => o.type === "profile")!;
  return { doc, feature, groove, panels };
}

describe("Edit… on a generated feature", () => {
  it("the box's groove pocket follows a new material thickness", () => {
    const { doc, feature, groove } = insertBox(17.6);
    expect(groove().depth).toBeCloseTo(-8.8, 6);
    regenerateFeature(doc, feature.id, { thickness: 12.1 });
    expect(groove().depth).toBeCloseTo(-6.05, 6);
  });

  it("a depth the user set themselves is theirs: Edit… leaves it alone", () => {
    const { doc, feature, groove } = insertBox(17.6);
    groove().depth = -5;
    regenerateFeature(doc, feature.id, { thickness: 12.1 });
    expect(groove().depth).toBe(-5);
  });

  it("an operation driven by an expression keeps its expression's value", () => {
    const { doc, feature, panels } = insertBox(17.6);
    // "Through" is already `-stock`, so it follows the blank, not the box param.
    expect(panels().paramExprs?.depth).toBe("-stock");
    const before = panels().depth;
    regenerateFeature(doc, feature.id, { thickness: 12.1 });
    expect(panels().depth).toBe(before);
    expect(panels().paramExprs?.depth).toBe("-stock");
  });
});
