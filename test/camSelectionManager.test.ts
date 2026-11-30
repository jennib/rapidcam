// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { type SupportedLocale, setLocaleSetting } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { CamSelectionManager } from "../src/ui/camBar/camSelectionManager";
import { mountCamBar } from "./support/camBar";

/**
 * The export-selection button read "Export N selected to one file" as a template
 * literal, so every language showed it in English. It is a plural key now; this
 * pins the singular and plural text each locale shows.
 */
const LABELS: Record<SupportedLocale, { one: string; other: string }> = {
  en: { one: "Export 1 selected to one file", other: "Export 2 selected to one file" },
  es: {
    one: "Exportar 1 trayectoria seleccionada en un solo archivo",
    other: "Exportar 2 trayectorias seleccionadas en un solo archivo",
  },
  fr: {
    one: "Exporter 1 trajectoire sélectionnée dans un seul fichier",
    other: "Exporter 2 trajectoires sélectionnées dans un seul fichier",
  },
  de: {
    one: "1 ausgewählten Werkzeugweg in eine Datei exportieren",
    other: "2 ausgewählte Werkzeugwege in eine Datei exportieren",
  },
  "zh-CN": {
    one: "合并导出所选 1 个刀路到一个文件",
    other: "合并导出所选 2 个刀路到一个文件",
  },
  ja: {
    one: "選択した 1 件を 1 つのファイルに書き出す",
    other: "選択した 2 件を 1 つのファイルに書き出す",
  },
};

/** The button text once `n` toolpaths are checked, in the given language. */
function buttonTextFor(locale: SupportedLocale, n: number): string {
  setLocaleSetting(locale);
  const manager = new CamSelectionManager();
  const host = document.createElement("div");
  const btn = manager.createButton(host, () => {});
  for (let i = 0; i < n; i++) manager.toggle(`op-${i}`, true);
  return btn.textContent ?? "";
}

afterEach(() => setLocaleSetting("en"));

describe("export-selection button label", () => {
  for (const locale of Object.keys(LABELS) as SupportedLocale[]) {
    it(`is translated into ${locale}, with singular and plural forms`, () => {
      expect(buttonTextFor(locale, 1)).toBe(LABELS[locale].one);
      expect(buttonTextFor(locale, 2)).toBe(LABELS[locale].other);
    });
  }

  it("is not the English text in any language other than English", () => {
    for (const locale of ["es", "fr", "de", "zh-CN", "ja"] as const) {
      expect(buttonTextFor(locale, 2), locale).not.toBe(LABELS.en.other);
    }
  });

  it("re-labels on a live language switch, without a new selection", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const bar = mountCamBar(host, new CADDocument({ width: 200, height: 200 }));
    const { selectionManager } = bar as unknown as { selectionManager: CamSelectionManager };
    selectionManager.toggle("op-a", true);

    const btn = host.querySelector(".cam-export-sel-btn") as HTMLElement;
    expect(btn.textContent).toBe(LABELS.en.one);

    // The checked op is not in the document, so the same re-render that re-labels the button also
    // drops the selection. What this pins is that the button now speaks German, with no new selection.
    setLocaleSetting("de");
    expect(btn.textContent).toBe("0 ausgewählte Werkzeugwege in eine Datei exportieren");
    host.remove();
  });
});

describe("send-selection button", () => {
  it("appears with a selection, hides without one, and hands over the checked ids", () => {
    setLocaleSetting("en");
    const manager = new CamSelectionManager();
    const host = document.createElement("div");
    let got: string[] | null = null;
    const btn = manager.createSendButton(host, (ids) => {
      got = [...ids];
    });
    expect(btn.style.display).toBe("none");

    manager.toggle("op-a", true);
    manager.toggle("op-b", true);
    expect(btn.style.display).toBe("");
    expect(btn.textContent).toBe("Send 2 selected to machine");
    btn.click();
    expect(got).toEqual(["op-a", "op-b"]);

    manager.clear();
    expect(btn.style.display).toBe("none");
  });

  it("is translated, not English, in every other language", () => {
    for (const locale of ["es", "fr", "de", "zh-CN", "ja"] as const) {
      setLocaleSetting(locale);
      const manager = new CamSelectionManager();
      const btn = manager.createSendButton(document.createElement("div"), () => {});
      manager.toggle("op-a", true);
      expect(btn.textContent, locale).not.toMatch(/Send|selected|cam\./);
      expect(btn.textContent, locale).toContain("1");
    }
  });

  it("sits in the CAM panel beside the export-selection button", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, new CADDocument({ width: 200, height: 200 }));
    const exp = host.querySelector(".cam-export-sel-btn");
    const send = host.querySelector(".cam-send-sel-btn");
    expect(send).not.toBeNull();
    expect(exp?.nextElementSibling).toBe(send);
    host.remove();
  });
});
