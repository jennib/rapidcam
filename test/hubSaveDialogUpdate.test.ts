// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getExamples } from "../src/io/examples";
import type { OwnedHubDesign } from "../src/io/rcamhub";

/**
 * Save to rcamhub, when the open document is one of your hub designs.
 *
 * The dialog has to say what a click will do — it writes version N+1 over a
 * design that may be PUBLISHED — and has to leave a way out of every refusal.
 * The one that matters most is a conflict: nothing was overwritten, the work is
 * still open, and the only honest next step is to save it as a new design.
 */

const m = {
  identity: { username: "jenni", displayName: null } as { username: string | null; displayName: string | null } | null,
  vocab: {
    categories: [{ slug: "brackets", label: "Brackets" }],
    licenses: [{ id: "CC-BY-4.0", label: "CC BY 4.0", commercial: true }],
  } as unknown,
  vocabAsked: [] as (string | null | undefined)[],
  update: vi.fn(),
  save: vi.fn(),
};

vi.mock("../src/io/rcamhub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/io/rcamhub")>()),
  hubIdentity: async () => m.identity,
  hubVocabularies: async (remixOf?: string | null) => {
    m.vocabAsked.push(remixOf);
    return m.vocab;
  },
  updateMyDesign: (input: unknown) => m.update(input),
  saveToHub: (input: unknown) => m.save(input),
  signInToHub: async () => ({ ok: false, reason: "cancelled" }),
}));

const { showHubSaveDialog } = await import("../src/ui/hubSaveDialog");

const file = getExamples()[0].file;
const owned: OwnedHubDesign = {
  username: "jenni",
  slug: "bracket",
  title: "Bracket",
  status: "draft",
  version: 3,
};

const card = () => document.querySelector(".feedback-dialog") as HTMLElement;
const button = (text: string) =>
  [...card().querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement | undefined;

async function open(extra: Record<string, unknown> = {}) {
  const onSaved = vi.fn();
  const onUpdated = vi.fn();
  showHubSaveDialog({ file, suggestedTitle: "Bracket", owned, onSaved, onUpdated, ...extra } as never);
  await vi.waitFor(() => expect(card().querySelector(".feedback-btn-send")).not.toBeNull());
  return { onSaved, onUpdated };
}

beforeEach(() => {
  document.body.innerHTML = "";
  m.identity = { username: "jenni", displayName: null };
  m.vocabAsked = [];
  m.update = vi.fn();
  m.save = vi.fn();
});

describe("update mode", () => {
  test("says exactly what it will do, and asks nothing about a remix of your own design", async () => {
    await open({ remixOf: "jenni/bracket" });
    expect(card().textContent).toContain("Saving over “Bracket” (draft) as version 4.");
    expect(button("Save version 4")).toBeDefined();
    // A remix lookup of your own design could end the dialog on "does not permit
    // derivatives" for your own work.
    expect(m.vocabAsked).toEqual([null]);
  });

  test("warns that a published design's new version is what everyone gets — only while it is published", async () => {
    await open({ owned: { ...owned, status: "draft" } });
    const note = [...card().querySelectorAll("p")].find((p) => p.textContent?.includes("everyone sees")) as HTMLElement;
    expect(note.style.display).toBe("none");

    const select = card().querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("draft");
    select.value = "published";
    select.dispatchEvent(new Event("change"));
    expect(note.style.display).toBe("");
  });

  test("starts from the design's own status", async () => {
    await open({ owned: { ...owned, status: "unlisted" } });
    expect((card().querySelector("select") as HTMLSelectElement).value).toBe("unlisted");
  });

  test("saves the file against the version it was opened at, with the status and note", async () => {
    m.update.mockResolvedValue({ ok: true, version: 4, url: "https://rcamhub.com/designs/jenni/bracket" });
    const { onUpdated } = await open();

    const select = card().querySelector("select") as HTMLSelectElement;
    select.value = "published";
    (card().querySelector('input[type="text"]') as HTMLInputElement).value = "wider slot";
    button("Save version 4")!.click();

    await vi.waitFor(() => expect(card().textContent).toContain("Saved as version 4"));
    expect(m.update).toHaveBeenCalledWith({
      slug: "bracket",
      file,
      baseVersion: 3,
      status: "published",
      changelog: "wider slot",
    });
    expect(onUpdated).toHaveBeenCalledWith({ ...owned, status: "published", version: 4 });
    expect(card().querySelector("a")?.getAttribute("href")).toBe("https://rcamhub.com/designs/jenni/bracket");
  });

  test("a success the hub did not record as a new version keeps the version it had — it never invents the next", async () => {
    // The file was saved, but the history row was not (the hub retries, then gives up).
    m.update.mockResolvedValue({ ok: true, version: null, url: "u" });
    const { onUpdated } = await open();
    button("Save version 4")!.click();
    await vi.waitFor(() => expect(onUpdated).toHaveBeenCalled());
    // 3, not 4: version 4 does not exist, and the hub refuses a save based on a
    // version it has not reached, so a guessed 4 would fail the NEXT save.
    expect(onUpdated.mock.calls[0][0].version).toBe(3);
    // And it does not say "Saved as version 4".
    await vi.waitFor(() => expect(card().textContent).toContain("not recorded as a new version"));
    expect(card().textContent).not.toContain("Saved as version");
  });
});

describe("when the save is refused", () => {
  test("a conflict overwrites nothing, turns Save off, and offers a new design", async () => {
    m.update.mockResolvedValue({ ok: false, kind: "conflict", latestVersion: 5, error: "newer" });
    const { onUpdated } = await open();
    button("Save version 4")!.click();

    await vi.waitFor(() => expect(card().textContent).toContain("A newer version was saved"));
    expect(onUpdated).not.toHaveBeenCalled();
    // Saving again could only fail the same way.
    expect(button("Save version 4")!.disabled).toBe(true);
    expect(button("Save as a new design instead")!.disabled).toBe(false);
  });

  test("a design that is gone says so and offers a new one", async () => {
    m.update.mockResolvedValue({ ok: false, kind: "gone" });
    await open();
    button("Save version 4")!.click();
    await vi.waitFor(() => expect(card().textContent).toContain("no longer on your rcamhub account"));
    expect(button("Save version 4")!.disabled).toBe(true);
  });

  test("an expired session can retry; so can an ordinary error", async () => {
    m.update.mockResolvedValue({ ok: false, kind: "signed-out" });
    await open();
    button("Save version 4")!.click();
    await vi.waitFor(() => expect(card().textContent).toContain("session has expired"));
    expect(button("Save version 4")!.disabled).toBe(false);

    m.update.mockResolvedValue({ ok: false, kind: "error", error: "That file does not match.", details: ["canvas.width"] });
    button("Save version 4")!.click();
    await vi.waitFor(() => expect(card().textContent).toContain("canvas.width"));
    expect(button("Save version 4")!.disabled).toBe(false);
  });

  test("'save as a new design instead' shows the create form, and creates with no lineage", async () => {
    m.update.mockResolvedValue({ ok: false, kind: "conflict", latestVersion: 5, error: "newer" });
    m.save.mockResolvedValue({ ok: true, url: "u", username: "jenni", slug: "bracket-2" });
    const { onSaved } = await open({ remixOf: "jenni/bracket" });
    button("Save version 4")!.click();
    await vi.waitFor(() => expect(button("Save as a new design instead")).toBeDefined());

    button("Save as a new design instead")!.click();
    expect(card().textContent).not.toContain("Saving over");
    expect(button("Save to rcamhub")).toBeDefined();

    button("Save to rcamhub")!.click();
    await vi.waitFor(() => expect(m.save).toHaveBeenCalled());
    expect(m.save.mock.calls[0][0].remixOf).toBeNull();
    expect(onSaved).toHaveBeenCalledWith({
      title: "Bracket",
      username: "jenni",
      slug: "bracket-2",
      published: false,
    });
  });
});

describe("when update mode does not apply", () => {
  test("not linked: the ordinary create form, and the remix lookup is the same as before", async () => {
    await open({ owned: null, remixOf: "maker/their-thing" });
    expect(card().textContent).not.toContain("Saving over");
    expect(button("Save to rcamhub")).toBeDefined();
    expect(m.vocabAsked).toEqual(["maker/their-thing"]);
  });

  test("signed in as someone other than the design's owner: the create form, never an update", async () => {
    m.identity = { username: "someone-else", displayName: null };
    await open();
    expect(card().textContent).not.toContain("Saving over");
    expect(button("Save to rcamhub")).toBeDefined();
    expect(m.update).not.toHaveBeenCalled();
  });

  test("creating reports where it landed, so the next Save can update it", async () => {
    m.save.mockResolvedValue({ ok: true, url: "u", username: "jenni", slug: "new-one" });
    const { onSaved } = await open({ owned: null });
    (card().querySelector('input[type="checkbox"]') as HTMLInputElement).checked = true;
    button("Save to rcamhub")!.click();
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(onSaved).toHaveBeenCalledWith({
      title: "Bracket",
      username: "jenni",
      slug: "new-one",
      published: true,
    });
  });
});
