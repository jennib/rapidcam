// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import {
  detectSystemLocale,
  getLocaleSetting,
  normalizeLocale,
  onLocaleChange,
  setLocaleSetting,
  t,
  tPlural,
} from "../src/i18n";
import { de } from "../src/i18n/locales/de";
import { en } from "../src/i18n/locales/en";
import { es } from "../src/i18n/locales/es";
import { fr } from "../src/i18n/locales/fr";
import { ja } from "../src/i18n/locales/ja";
import { zh } from "../src/i18n/locales/zh";
import { CADDocument } from "../src/model/document";
import { command, labelFor } from "../src/shell/commands";
import type { SolveResult } from "../src/solver/solver";
import { getToolHint } from "../src/tools/shortcuts";
import { type Tool, type ToolContext, ToolManager } from "../src/tools/tool";
import { AlignBar } from "../src/ui/alignBar";
import { ConstraintBar } from "../src/ui/constraintBar";
import { DesignTreePanel } from "../src/ui/designTree";
import { showFeedbackDialog } from "../src/ui/feedbackDialog";
import { FileMenu } from "../src/ui/fileMenu";
import { openFlipDialog } from "../src/ui/flipDialog";
import { FLAG_ICONS } from "../src/ui/flagIcons";
import { LanguageMenu } from "../src/ui/languageMenu";
import { mountTree } from "./support/designTree";
import { getMachineKindLabel, getToolTypeLabel } from "../src/ui/modelLabels";
import { openNewProjectDialog } from "../src/ui/newProjectDialog";
import { showMachineSettingsDialog } from "../src/ui/postSettingsDialog";
import { showPrivacyDialog } from "../src/ui/privacyDialog";
import { PropertiesBar } from "../src/ui/propertiesBar";
import { SettingsBar } from "../src/ui/settingsBar";
import { detachedDimensionLabel, solveStatusLabel } from "../src/ui/statusBar";
import { openToolLibraryDialog } from "../src/ui/toolLibraryDialog";
import { ToolPalette } from "../src/ui/toolPalette";
import { VariablesBar } from "../src/ui/variablesBar";
import { ViewMenu } from "../src/ui/viewMenu";
import { closeWelcomeScreen, formatRelativeTime, showWelcomeScreen } from "../src/ui/welcomeScreen";
import { mountCamBar } from "./support/camBar";

const mockSolve = (o: Partial<SolveResult>): SolveResult => ({
  hasConstraints: true,
  converged: true,
  residualNorm: 0,
  dof: 0,
  variables: 8,
  equations: 8,
  ...o,
});

describe("i18n language detection and normalization", () => {
  it("normalizes locale tags accurately", () => {
    expect(normalizeLocale("es-ES")).toBe("es");
    expect(normalizeLocale("es-MX")).toBe("es");
    expect(normalizeLocale("es")).toBe("es");
    expect(normalizeLocale("fr-FR")).toBe("fr");
    expect(normalizeLocale("fr-CA")).toBe("fr");
    expect(normalizeLocale("fr")).toBe("fr");
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeLocale("zh-SG")).toBe("zh-CN");
    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("zh-TW")).toBeNull();
    expect(normalizeLocale("zh-HK")).toBeNull();
    expect(normalizeLocale("zh-MO")).toBeNull();
    expect(normalizeLocale("zh-Hant")).toBeNull();
    expect(normalizeLocale("zh-Hant-TW")).toBeNull();
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("en-GB")).toBe("en");
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("de-DE")).toBe("de");
    expect(normalizeLocale("de-AT")).toBe("de");
    expect(normalizeLocale("de-CH")).toBe("de");
    expect(normalizeLocale("de")).toBe("de");
    expect(normalizeLocale("ja-JP")).toBe("ja");
    expect(normalizeLocale("ja")).toBe("ja");
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale(null)).toBeNull();
  });

  it("prioritizes desktop bridge override over navigator", () => {
    expect(detectSystemLocale("es-ES")).toBe("es");
    expect(detectSystemLocale("fr-FR")).toBe("fr");
    expect(detectSystemLocale("zh-CN")).toBe("zh-CN");
    expect(detectSystemLocale("de-DE")).toBe("de");
  });

  it("falls back to en when no supported languages match", () => {
    expect(detectSystemLocale("ko-KR")).toBe("en");
  });
});

describe("i18n dictionaries parity", () => {
  it("ensures Spanish dictionary contains all English keys with non-empty strings", () => {
    function verifyKeys(
      enObj: Record<string, unknown>,
      targetObj: Record<string, unknown>,
      prefix = "",
    ) {
      for (const [key, enVal] of Object.entries(enObj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        expect(targetObj, `Spanish dictionary missing key: ${fullKey}`).toHaveProperty(key);

        const targetVal = targetObj[key];
        if (typeof enVal === "object" && enVal !== null) {
          expect(typeof targetVal).toBe("object");
          verifyKeys(
            enVal as Record<string, unknown>,
            targetVal as Record<string, unknown>,
            fullKey,
          );
        } else {
          expect(typeof targetVal).toBe("string");
          expect((targetVal as string).length).toBeGreaterThan(0);
        }
      }
    }

    verifyKeys(en as unknown as Record<string, unknown>, es as unknown as Record<string, unknown>);
  });

  it("ensures German dictionary contains all English keys with non-empty strings", () => {
    function verifyKeys(
      enObj: Record<string, unknown>,
      targetObj: Record<string, unknown>,
      prefix = "",
    ) {
      for (const [key, enVal] of Object.entries(enObj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        expect(targetObj, `German dictionary missing key: ${fullKey}`).toHaveProperty(key);

        const targetVal = targetObj[key];
        if (typeof enVal === "object" && enVal !== null) {
          expect(typeof targetVal).toBe("object");
          verifyKeys(
            enVal as Record<string, unknown>,
            targetVal as Record<string, unknown>,
            fullKey,
          );
        } else {
          expect(typeof targetVal).toBe("string");
          expect((targetVal as string).length).toBeGreaterThan(0);
        }
      }
    }

    verifyKeys(en as unknown as Record<string, unknown>, de as unknown as Record<string, unknown>);
  });

  it("ensures French dictionary contains all English keys with non-empty strings", () => {
    function verifyKeys(
      enObj: Record<string, unknown>,
      targetObj: Record<string, unknown>,
      prefix = "",
    ) {
      for (const [key, enVal] of Object.entries(enObj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        expect(targetObj, `French dictionary missing key: ${fullKey}`).toHaveProperty(key);

        const targetVal = targetObj[key];
        if (typeof enVal === "object" && enVal !== null) {
          expect(typeof targetVal).toBe("object");
          verifyKeys(
            enVal as Record<string, unknown>,
            targetVal as Record<string, unknown>,
            fullKey,
          );
        } else {
          expect(typeof targetVal).toBe("string");
          expect((targetVal as string).length).toBeGreaterThan(0);
        }
      }
    }

    verifyKeys(en as unknown as Record<string, unknown>, fr as unknown as Record<string, unknown>);
  });

  it("ensures Chinese dictionary contains all English keys with non-empty strings", () => {
    function verifyKeys(
      enObj: Record<string, unknown>,
      targetObj: Record<string, unknown>,
      prefix = "",
    ) {
      for (const [key, enVal] of Object.entries(enObj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        // zh-CN only requires "other" for plural nodes; "one" is optional
        if (key === "one" && "other" in enObj) {
          if (!(key in targetObj)) continue;
        }
        expect(targetObj, `Chinese dictionary missing key: ${fullKey}`).toHaveProperty(key);

        const targetVal = targetObj[key];
        if (typeof enVal === "object" && enVal !== null) {
          expect(typeof targetVal).toBe("object");
          verifyKeys(
            enVal as Record<string, unknown>,
            targetVal as Record<string, unknown>,
            fullKey,
          );
        } else {
          expect(typeof targetVal).toBe("string");
          expect((targetVal as string).length).toBeGreaterThan(0);
        }
      }
    }

    verifyKeys(en as unknown as Record<string, unknown>, zh as unknown as Record<string, unknown>);
  });

  it("ensures Japanese dictionary contains all English keys with non-empty strings", () => {
    function verifyKeys(
      enObj: Record<string, unknown>,
      targetObj: Record<string, unknown>,
      prefix = "",
    ) {
      for (const [key, enVal] of Object.entries(enObj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        // Japanese has one plural form, like zh-CN: "one" is optional where "other" exists.
        if (key === "one" && "other" in enObj) {
          if (!(key in targetObj)) continue;
        }
        expect(targetObj, `Japanese dictionary missing key: ${fullKey}`).toHaveProperty(key);

        const targetVal = targetObj[key];
        if (typeof enVal === "object" && enVal !== null) {
          expect(typeof targetVal).toBe("object");
          verifyKeys(
            enVal as Record<string, unknown>,
            targetVal as Record<string, unknown>,
            fullKey,
          );
        } else {
          expect(typeof targetVal).toBe("string");
          expect((targetVal as string).length).toBeGreaterThan(0);
        }
      }
    }

    verifyKeys(en as unknown as Record<string, unknown>, ja as unknown as Record<string, unknown>);
  });
});

describe("t() translation helper", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("translates common keys in English", () => {
    setLocaleSetting("en");
    expect(t("common.ok")).toBe("OK");
    expect(t("common.cancel")).toBe("Cancel");
    expect(t("cam.materialTest")).toBe("Material Test");
  });

  it("translates common keys in German", () => {
    setLocaleSetting("de");
    expect(t("common.ok")).toBe("OK");
    expect(t("common.cancel")).toBe("Abbrechen");
    expect(t("cam.materialTest")).toBe("Materialtest");
  });

  it("translates common keys in Spanish", () => {
    setLocaleSetting("es");
    expect(t("common.ok")).toBe("Aceptar");
    expect(t("common.cancel")).toBe("Cancelar");
    expect(t("cam.materialTest")).toBe("Test de material");
  });

  it("translates common keys in French", () => {
    setLocaleSetting("fr");
    expect(t("common.ok")).toBe("OK");
    expect(t("common.cancel")).toBe("Annuler");
    expect(t("cam.materialTest")).toBe("Test matériau");
  });

  it("translates common keys in Simplified Chinese", () => {
    setLocaleSetting("zh-CN");
    expect(t("common.ok")).toBe("确定");
    expect(t("common.cancel")).toBe("取消");
    expect(t("cam.materialTest")).toBe("材料测试");
  });

  it("interpolates parameters", () => {
    setLocaleSetting("en");
    expect(t("topbar.autoLanguage", { detected: "Français" })).toBe(
      "System default (Auto: Français)",
    );
  });

  it("returns key as-is for non-existent path", () => {
    expect(t("non.existent.path")).toBe("non.existent.path");
  });
});

describe("locale preference settings", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("defaults to auto", () => {
    expect(getLocaleSetting()).toBe("auto");
  });

  it("persists explicit setting", () => {
    setLocaleSetting("es");
    expect(localStorage.getItem(StorageKeys.locale)).toBe("es");
    expect(getLocaleSetting()).toBe("es");

    setLocaleSetting("fr");
    expect(localStorage.getItem(StorageKeys.locale)).toBe("fr");
    expect(getLocaleSetting()).toBe("fr");

    setLocaleSetting("auto");
    expect(localStorage.getItem(StorageKeys.locale)).toBeNull();
    expect(getLocaleSetting()).toBe("auto");
  });

  it("notifies listeners on onLocaleChange without page reload", () => {
    const fired: string[] = [];
    const unsubscribe = onLocaleChange((loc) => fired.push(loc));

    setLocaleSetting("es");
    setLocaleSetting("fr");
    setLocaleSetting("zh-CN");
    unsubscribe();
    setLocaleSetting("en");

    expect(fired).toEqual(["es", "fr", "zh-CN"]);
  });
});

describe("LanguageMenu UI component", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("mounts button in host with flag and label", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);

    const menu = new LanguageMenu(host);
    const btn = host.querySelector("button.language-menu-btn");
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain("English");
    expect(btn?.innerHTML).toContain("svg");

    menu.close();
  });

  it("opens dropdown with all options on click", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);

    const menu = new LanguageMenu(host);
    const btn = host.querySelector("button.language-menu-btn") as HTMLButtonElement;

    btn.click();
    const dropdown = document.body.querySelector(".language-dropdown") as HTMLElement;
    expect(dropdown).not.toBeNull();
    expect(dropdown.style.display).toBe("block");

    const items = dropdown.querySelectorAll(".lang-menu-item");
    // Auto + 6 supported locales = 7 options
    expect(items.length).toBe(7);

    menu.close();
    expect(dropdown.style.display).toBe("none");
  });

  it("updates button in-place when a language is selected without reloading", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);

    new LanguageMenu(host);
    const btn = host.querySelector("button.language-menu-btn") as HTMLButtonElement;
    expect(btn.textContent).toContain("English");

    // Open and pick Spanish (index 2: 0=Auto, 1=en, 2=es, 3=fr, 4=de, 5=zh-CN)
    btn.click();
    const dropdown = document.body.querySelector(".language-dropdown") as HTMLElement;
    const items = dropdown.querySelectorAll(".lang-menu-item");
    (items[2] as HTMLElement).click();

    expect(getLocaleSetting()).toBe("es");
    expect(btn.textContent).toContain("Español");
  });

  it("picking Deutsch switches the interface to German in place", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);

    new LanguageMenu(host);
    const btn = host.querySelector("button.language-menu-btn") as HTMLButtonElement;

    btn.click();
    const dropdown = document.body.querySelector(".language-dropdown") as HTMLElement;
    const items = dropdown.querySelectorAll(".lang-menu-item");
    (items[4] as HTMLElement).click();

    expect(getLocaleSetting()).toBe("de");
    expect(btn.textContent).toContain("Deutsch");
  });

  describe("under Auto", () => {
    function mountAuto(systemLanguages: string[]) {
      vi.spyOn(navigator, "languages", "get").mockReturnValue(systemLanguages);
      setLocaleSetting("auto");
      const host = document.createElement("div");
      document.body.appendChild(host);
      new LanguageMenu(host);
      return host.querySelector("button.language-menu-btn") as HTMLButtonElement;
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** An icon as the DOM re-serialises it, so a source string and a rendered one compare. */
    const rendered = (svg: string): string => {
      const d = document.createElement("div");
      d.innerHTML = svg;
      return d.innerHTML;
    };

    it("shows the detected language's name, not the word Auto", () => {
      const btn = mountAuto(["fr-FR"]);
      expect(btn.querySelector(".lang-name")?.textContent).toBe("Français");
      expect(btn.textContent).not.toContain("Auto");
    });

    it("keeps the globe in place of a flag, and the tooltip says it is following the system", () => {
      const btn = mountAuto(["es-MX"]);
      expect(btn.querySelector(".lang-flag-wrap")?.innerHTML).toBe(rendered(FLAG_ICONS.globe));
      expect(btn.title).toContain("Español"); // "… (Auto: Español)" — what it detected
    });

    it("shows English when the system language is not one we ship", () => {
      const btn = mountAuto(["ko-KR"]);
      expect(btn.querySelector(".lang-name")?.textContent).toBe("English");
    });

    it("an explicit choice still shows its own flag, not the globe", () => {
      const btn = mountAuto(["fr-FR"]);
      setLocaleSetting("zh-CN");
      expect(btn.querySelector(".lang-name")?.textContent).toBe("简体中文");
      expect(btn.querySelector(".lang-flag-wrap")?.innerHTML).toBe(rendered(FLAG_ICONS["zh-CN"]));
      expect(btn.title).not.toContain("Auto");
    });
  });
});

describe("Tooltips, Design and Toolpaths strips, and Menus translation", () => {
  beforeEach(() => {
    localStorage.clear();
    setLocaleSetting("en");
    document.body.innerHTML = "";
  });

  it("updates tool palette tooltips reactively across all locales", () => {
    const host = document.createElement("aside");
    document.body.appendChild(host);

    const tools: Tool[] = [
      { id: "select", label: "Select", icon: "" },
      { id: "line", label: "Line", icon: "" },
      { id: "rect", label: "Rectangle", icon: "" },
    ];
    const dummyCtx = { requestRender() {} } as unknown as ToolContext;
    const manager = new ToolManager(dummyCtx, tools, "select");
    new ToolPalette(host, manager, () => {});

    const treeBtn = host.querySelector("#design-tree-toggle") as HTMLElement;
    const lineBtn = host.querySelector('button[data-tool="line"]') as HTMLElement;
    const rectBtn = host.querySelector('button[data-tool="rect"]') as HTMLElement;

    // English defaults
    expect(treeBtn.dataset.tip).toBe("Design Tree (Ctrl+B)");
    expect(lineBtn.dataset.tip).toBe("Line (L)");
    expect(rectBtn.dataset.tip).toBe("Rectangle (R)");

    // Switch to French
    setLocaleSetting("fr");
    expect(treeBtn.dataset.tip).toBe("Arborescence (Ctrl+B)");
    expect(lineBtn.dataset.tip).toBe("Ligne (L)");
    expect(rectBtn.dataset.tip).toBe("Rectangle (R)");

    // Switch to Chinese
    setLocaleSetting("zh-CN");
    expect(treeBtn.dataset.tip).toBe("设计树 (Ctrl+B)");
    expect(lineBtn.dataset.tip).toBe("直线 (L)");
    expect(rectBtn.dataset.tip).toBe("矩形 (R)");
  });

  it("updates Design Tree strip header and sections reactively", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const doc = new CADDocument({ width: 200, height: 200 });
    new DesignTreePanel({
      container: host,
      doc,
      onHoverEntity: () => {},
      onHoverDimension: () => {},
      onHoverConstraint: () => {},
      pushHistory: () => {},
      onDeleteSelection: () => {},
    });

    const titleEl = host.querySelector(".design-tree-title") as HTMLElement;
    const newLayer = () => host.querySelector(".layer-add-btn")?.textContent;

    expect(titleEl.textContent).toBe("Design Tree");
    expect(newLayer()).toBe("+ New Layer");

    setLocaleSetting("fr");
    expect(titleEl.textContent).toBe("Arborescence de conception");
    expect(newLayer()).toBe("+ Nouveau calque");

    setLocaleSetting("zh-CN");
    expect(titleEl.textContent).toBe("设计树");
    expect(newLayer()).toBe("+ 新建图层");
  });

  it("updates Toolpaths (CAM) strip buttons, empty state, and tooltips reactively", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const doc = new CADDocument({ width: 200, height: 200 });
    mountCamBar(host, doc);

    const titleEl = host.querySelector(".cam-title") as HTMLElement;
    const addBtn = host.querySelector(".cam-add-btn") as HTMLElement;
    const genBtn = host.querySelector(".cam-gen-btn") as HTMLButtonElement;

    // English
    expect(titleEl.textContent).toBe("Toolpaths");
    expect(addBtn.textContent).toBe("+ Add Toolpath");
    expect(genBtn.textContent).toBe("Generate G-code");
    expect(genBtn.title).toBe("Add at least one toolpath first");
    expect(host.querySelector(".cam-ops-empty")?.textContent).toContain("No toolpaths yet");

    // French
    setLocaleSetting("fr");
    expect(titleEl.textContent).toBe("Trajectoires");
    expect(addBtn.textContent).toBe("+ Ajouter trajectoire");
    expect(genBtn.textContent).toBe("Générer G-code");
    expect(genBtn.title).toBe("Ajouter d'abord au moins une trajectoire");
    expect(host.querySelector(".cam-ops-empty")?.textContent).toContain("Aucune trajectoire");

    // Chinese
    setLocaleSetting("zh-CN");
    expect(titleEl.textContent).toBe("刀路");
    expect(addBtn.textContent).toBe("+ 添加刀路");
    expect(genBtn.textContent).toBe("生成 G 代码");
    expect(genBtn.title).toBe("请先添加至少一条刀路");
    expect(host.querySelector(".cam-ops-empty")?.textContent).toContain("暂无刀路");
  });

  it("translates menus across all locales", () => {
    // Test File menu
    const fileHost = document.createElement("div");
    document.body.appendChild(fileHost);
    const fileMenu = new FileMenu(fileHost, {
      onNew: () => {},
      onStartScreen: () => {},
      onOpen: () => {},
      onCompare: () => {},
      onSave: () => {},
      onSaveAs: () => {},
      onCopyFile: () => {},
      onShareLink: () => {},
      onSaveToHub: () => {},
      onOpenRecent: () => {},
      onOpenExample: () => {},
      onImportSvg: () => {},
      onImportDxf: () => {},
      onImportImage: () => {},
      onImportStl: () => {},
      onExportSvg: () => {},
      onExportDxf: () => {},
      onExportStl: () => {},
      onOpenInDesktop: () => {},
      onSaveSetup: () => {},
      onLoadSetup: () => {},
    });

    const fileBtn = fileHost.querySelector("button.btn") as HTMLButtonElement;
    fileBtn.click();
    const fileDropdown = document.body.querySelector(".fmenu-dropdown") as HTMLElement;
    expect(fileDropdown.textContent).toContain("New Project");
    expect(fileDropdown.textContent).toContain("Start Screen");
    fileMenu.close();

    setLocaleSetting("fr");
    fileBtn.click();
    expect(fileDropdown.textContent).toContain("Nouveau projet");
    expect(fileDropdown.textContent).toContain("Écran d'accueil");
    fileMenu.close();

    setLocaleSetting("zh-CN");
    fileBtn.click();
    expect(fileDropdown.textContent).toContain("新建项目");
    expect(fileDropdown.textContent).toContain("开始屏幕");
    fileMenu.close();

    // Test Edit command label translations
    const copyCmd = command("copy");
    const dummyCtx = {} as any;
    expect(labelFor(copyCmd, dummyCtx, "edit-menu")).toBe("复制");
    setLocaleSetting("fr");
    expect(labelFor(copyCmd, dummyCtx, "edit-menu")).toBe("Copier");
    setLocaleSetting("en");
    expect(labelFor(copyCmd, dummyCtx, "edit-menu")).toBe("Copy");
  });

  it("translates ConstraintBar and AlignBar tooltips and headers across locales", () => {
    setLocaleSetting("en");
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    const cbHost = document.createElement("div");
    const abHost = document.createElement("div");
    new ConstraintBar(
      cbHost,
      doc,
      () => null,
      () => {},
      () => {},
    );
    new AlignBar(abHost, doc, () => {});

    const cbLabel = cbHost.querySelector(".cb-label") as HTMLElement;
    const firstCbBtn = cbHost.querySelector("button.cbtn") as HTMLButtonElement;
    const abLabel = abHost.querySelector(".cb-label") as HTMLElement;
    const firstAbBtn = abHost.querySelector("button.cbtn") as HTMLButtonElement;

    expect(cbLabel.textContent).toBe("Constraints");
    expect(firstCbBtn.title).toContain("Coincident — Puts the two points in the same place");
    expect(abLabel.textContent).toBe("Align");
    expect(firstAbBtn.title).toBe("Center horizontally in the selected shape");

    // French
    setLocaleSetting("fr");
    expect(cbLabel.textContent).toBe("Contraintes");
    expect(cbHost.querySelector(".cb-hint")?.textContent).toMatch(/^Sélectionnez des formes/);
    expect(firstCbBtn.title).toContain("Coïncident — Place les deux points au même endroit");
    expect(abLabel.textContent).toBe("Aligner");
    expect(firstAbBtn.title).toBe("Centrer horizontalement dans la forme sélectionnée");

    // Chinese
    setLocaleSetting("zh-CN");
    expect(cbLabel.textContent).toBe("约束");
    expect(firstCbBtn.title).toContain("重合 — 把两个点放在同一位置");
    expect(abLabel.textContent).toBe("对齐");
    expect(firstAbBtn.title).toBe("在所选图形中水平居中");
  });

  it("translates SettingsBar, PropertiesBar, VariablesBar, and LayersBar across locales", () => {
    setLocaleSetting("en");
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");

    const sbHost = document.createElement("div");
    const pbHost = document.createElement("div");
    const vbHost = document.createElement("div");
    const lbHost = document.createElement("div");

    new SettingsBar(
      sbHost,
      doc,
      () => {},
      () => {},
    );
    new PropertiesBar(
      pbHost,
      doc,
      () => {},
      () => {},
      () => {},
      () => true,
    );
    new VariablesBar(
      vbHost,
      doc,
      () => {},
      () => {},
    );
    mountTree(lbHost, doc);

    // English checks
    expect(sbHost.querySelector(".settings-title")?.textContent).toBe("Project Settings");
    expect(pbHost.querySelector(".props-title")?.textContent).toBe("Properties");
    expect(pbHost.querySelector(".props-empty")?.textContent).toContain(
      "Select an object to edit its properties.",
    );
    expect(vbHost.querySelector(".vars-title")?.textContent).toBe("Variables");
    expect(vbHost.querySelector("button.vars-add")?.textContent).toBe("+ Add variable");
    expect(lbHost.querySelector(".tree-heading-title")?.textContent).toBe("Layers");
    expect(lbHost.querySelector(".layer-add-btn")?.textContent).toBe("+ New Layer");

    // French checks
    setLocaleSetting("fr");
    expect(sbHost.querySelector(".settings-title")?.textContent).toBe("Paramètres du projet");
    expect(pbHost.querySelector(".props-title")?.textContent).toBe("Propriétés");
    expect(pbHost.querySelector(".props-empty")?.textContent).toContain(
      "Sélectionnez un objet pour modifier ses propriétés.",
    );
    expect(vbHost.querySelector(".vars-title")?.textContent).toBe("Variables");
    expect(vbHost.querySelector("button.vars-add")?.textContent).toBe("+ Ajouter une variable");
    expect(lbHost.querySelector(".tree-heading-title")?.textContent).toBe("Calques");
    expect(lbHost.querySelector(".layer-add-btn")?.textContent).toBe("+ Nouveau calque");

    // Chinese checks
    setLocaleSetting("zh-CN");
    expect(sbHost.querySelector(".settings-title")?.textContent).toBe("项目设置");
    expect(pbHost.querySelector(".props-title")?.textContent).toBe("属性");
    expect(pbHost.querySelector(".props-empty")?.textContent).toContain(
      "请选择一个对象以编辑其属性。",
    );
    expect(vbHost.querySelector(".vars-title")?.textContent).toBe("变量");
    expect(vbHost.querySelector("button.vars-add")?.textContent).toBe("+ 添加变量");
    expect(lbHost.querySelector(".tree-heading-title")?.textContent).toBe("图层");
    expect(lbHost.querySelector(".layer-add-btn")?.textContent).toBe("+ 新建图层");
  });

  it("translates Machine Settings and Send Feedback dialogs across locales", () => {
    setLocaleSetting("en");
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");

    // Machine settings in EN
    showMachineSettingsDialog({ doc, pushHistory: () => {} });
    let modal = document.querySelector(".post-settings-dialog") as HTMLElement;
    expect(modal.querySelector(".post-settings-title")?.textContent).toBe("Machine Settings");
    expect(modal.textContent).toContain("Machine type");
    (modal.querySelector(".about-close") as HTMLButtonElement).click();

    // Machine settings in FR
    setLocaleSetting("fr");
    showMachineSettingsDialog({ doc, pushHistory: () => {} });
    modal = document.querySelector(".post-settings-dialog") as HTMLElement;
    expect(modal.querySelector(".post-settings-title")?.textContent).toBe("Paramètres machine");
    expect(modal.textContent).toContain("Type de machine");
    (modal.querySelector(".about-close") as HTMLButtonElement).click();

    // Machine settings in ZH
    setLocaleSetting("zh-CN");
    showMachineSettingsDialog({ doc, pushHistory: () => {} });
    modal = document.querySelector(".post-settings-dialog") as HTMLElement;
    expect(modal.querySelector(".post-settings-title")?.textContent).toBe("机床设置");
    expect(modal.textContent).toContain("机床类型");
    (modal.querySelector(".about-close") as HTMLButtonElement).click();

    // Feedback dialog in EN
    setLocaleSetting("en");
    showFeedbackDialog();
    let fbModal = document.querySelector(".feedback-dialog") as HTMLElement;
    expect(fbModal.querySelector(".feedback-title")?.textContent).toBe("Send Feedback");
    expect(fbModal.textContent).toContain("Category");
    (fbModal.querySelector(".about-close") as HTMLButtonElement).click();

    // Feedback dialog in FR
    setLocaleSetting("fr");
    showFeedbackDialog();
    fbModal = document.querySelector(".feedback-dialog") as HTMLElement;
    expect(fbModal.querySelector(".feedback-title")?.textContent).toBe("Envoyer des commentaires");
    expect(fbModal.textContent).toContain("Catégorie");
    (fbModal.querySelector(".about-close") as HTMLButtonElement).click();

    // Feedback dialog in ZH
    setLocaleSetting("zh-CN");
    showFeedbackDialog();
    fbModal = document.querySelector(".feedback-dialog") as HTMLElement;
    expect(fbModal.querySelector(".feedback-title")?.textContent).toBe("发送反馈");
    expect(fbModal.textContent).toContain("反馈类型");
    (fbModal.querySelector(".about-close") as HTMLButtonElement).click();
  });

  it("translates machine kind labels across locales", () => {
    setLocaleSetting("en");
    expect(getMachineKindLabel("mill")).toBe("CNC Mill / Router");
    expect(getMachineKindLabel("mill-rotary")).toBe("CNC Mill — Rotary / 4th axis");
    expect(getMachineKindLabel("laser")).toBe("Laser");
    expect(getMachineKindLabel("laser-rotary")).toBe("Laser — Rotary (cylinder)");

    setLocaleSetting("fr");
    expect(getMachineKindLabel("mill")).toBe("Fraiseuse CNC");
    expect(getMachineKindLabel("mill-rotary")).toBe("Fraiseuse CNC — Axe rotatif / 4e axe");
    expect(getMachineKindLabel("laser")).toBe("Laser");
    expect(getMachineKindLabel("laser-rotary")).toBe("Laser — Rotatif (cylindre)");

    setLocaleSetting("zh-CN");
    expect(getMachineKindLabel("mill")).toBe("CNC 雕刻机 / 铣床");
    expect(getMachineKindLabel("mill-rotary")).toBe("CNC 铣床 — 旋转 / 第四轴");
    expect(getMachineKindLabel("laser")).toBe("激光机");
    expect(getMachineKindLabel("laser-rotary")).toBe("激光 — 旋转轴（圆柱体）");
  });

  it("translates tool type labels across locales", () => {
    setLocaleSetting("en");
    expect(getToolTypeLabel("end-mill")).toBe("End Mill");
    expect(getToolTypeLabel("ball-nose")).toBe("Ball Nose");
    expect(getToolTypeLabel("v-bit")).toBe("V-Bit");
    expect(getToolTypeLabel("drill")).toBe("Drill");
    expect(getToolTypeLabel("tapered-ball-nose")).toBe("Tapered Ball Nose");

    setLocaleSetting("fr");
    expect(getToolTypeLabel("end-mill")).toBe("Fraise droite");
    expect(getToolTypeLabel("ball-nose")).toBe("Fraise hémisphérique");
    expect(getToolTypeLabel("v-bit")).toBe("Fraise en V");
    expect(getToolTypeLabel("drill")).toBe("Foret");
    expect(getToolTypeLabel("tapered-ball-nose")).toBe("Fraise conique à bout hémisphérique");

    setLocaleSetting("zh-CN");
    expect(getToolTypeLabel("end-mill")).toBe("平底铣刀");
    expect(getToolTypeLabel("ball-nose")).toBe("球头铣刀");
    expect(getToolTypeLabel("v-bit")).toBe("V 型雕刻刀");
    expect(getToolTypeLabel("drill")).toBe("钻头");
    expect(getToolTypeLabel("tapered-ball-nose")).toBe("锥度球头刀");
  });

  it("translates ViewMenu UI scale options across locales", () => {
    setLocaleSetting("zh-CN");
    const host = document.createElement("div");
    const vm = new ViewMenu(host, {
      onFit: () => {},
      onZoomSelection: () => {},
      hasSelection: () => true,
      onToggleDimensions: () => {},
      areDimensionsVisible: () => false,
      onTogglePartNotes: () => {},
      arePartNotesVisible: () => true,
      onToggleToolpaths: () => {},
      areToolpathsVisible: () => false,
      onToggleSwath: () => {},
      isSwathVisible: () => false,
      onToggleRotaryWrap: () => {},
      isRotaryWrapVisible: () => false,
      isRotaryDoc: () => false,
      cuts: () => ({
        available: true,
        shown: false,
        turned: false,
        playable: true,
        playing: false,
        autoTop: true,
        toggle: () => {},
        toggleTurn: () => {},
        togglePlay: () => {},
        toggleAutoTop: () => {},
      }),
    });

    const btn = host.querySelector("button") as HTMLButtonElement;
    btn.click();
    const dropdown = document.querySelector(".fmenu-dropdown") as HTMLElement;
    expect(dropdown.textContent).toContain("界面大小");
    expect(dropdown.textContent).toContain("正常");
    expect(dropdown.textContent).toContain("大");
    expect(dropdown.textContent).toContain("更大");

    setLocaleSetting("en");
    vm.relabel();
    expect(dropdown.textContent).toContain("Interface Size");
    expect(dropdown.textContent).toContain("Normal");
    expect(dropdown.textContent).toContain("Large");
    expect(dropdown.textContent).toContain("Larger");

    vm.close();
  });

  it("translates flipDialog across locales reactively", () => {
    setLocaleSetting("en");
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    openFlipDialog({
      doc,
      onPreview: () => {},
      onDone: () => {},
    });

    const backdrop = document.querySelector(".tp-backdrop") as HTMLElement;
    expect(backdrop).not.toBeNull();
    const h3 = backdrop.querySelector("h3") as HTMLElement;
    expect(h3.textContent).toBe("Two-sided machining (Flip)");
    expect(backdrop.textContent).toContain("Enable two-sided");
    expect(backdrop.textContent).toContain("Flip direction");
    expect(backdrop.textContent).toContain("Left ↔ right (mirror horizontally)");

    // Reactive update on locale change
    setLocaleSetting("zh-CN");
    expect(h3.textContent).toBe("双面加工（翻转）");
    expect(backdrop.textContent).toContain("启用双面加工");
    expect(backdrop.textContent).toContain("翻转方向");
    expect(backdrop.textContent).toContain("左 ↔ 右（水平镜像）");
    expect(backdrop.textContent).toContain("定位销");
    expect(backdrop.textContent).toContain("无（靠山 / 边角）");

    // Close dialog
    const cancelBtn = backdrop.querySelectorAll(".tp-dialog-footer button")[0] as HTMLButtonElement;
    cancelBtn.click();
    expect(document.querySelector(".tp-backdrop")).toBeNull();
  });

  it("translates toolLibraryDialog across locales reactively", () => {
    setLocaleSetting("zh-CN");
    openToolLibraryDialog("mm");

    const backdrop = document.getElementById("tlib-backdrop") as HTMLElement;
    expect(backdrop).not.toBeNull();
    const h3 = backdrop.querySelector(".tp-dialog-header h3") as HTMLElement;
    expect(h3.textContent).toBe("刀具库管理器");

    const searchInput = backdrop.querySelector(".tlib-search-input") as HTMLInputElement;
    expect(searchInput.placeholder).toBe("过滤刀具...");

    const newBtn = backdrop.querySelector(".cam-add-btn") as HTMLButtonElement;
    expect(newBtn.textContent).toBe("+ 新建刀具");

    // Reactive update to French
    setLocaleSetting("fr");
    expect(h3.textContent).toBe("Gestionnaire de bibliothèque d'outils");
    expect(searchInput.placeholder).toBe("Filtrer les outils...");
    expect(newBtn.textContent).toBe("+ Nouvel outil");

    // Reactive update to English
    setLocaleSetting("en");
    expect(h3.textContent).toBe("Tool Library Manager");
    expect(searchInput.placeholder).toBe("Filter tools...");
    expect(newBtn.textContent).toBe("+ New Tool");

    // Close dialog
    const closeBtn = backdrop.querySelector(".tp-dialog-close") as HTMLButtonElement;
    closeBtn.click();
    expect(document.getElementById("tlib-backdrop")).toBeNull();
  });

  it("translates formatRelativeTime across locales", () => {
    const now = 1000000000000;
    setLocaleSetting("en");
    expect(formatRelativeTime(now - 30 * 1000, now)).toBe("Just now");
    expect(formatRelativeTime(now - 5 * 60 * 1000, now)).toBe("5 min ago");
    expect(formatRelativeTime(now - 3 * 3600 * 1000, now)).toBe("3 h ago");
    expect(formatRelativeTime(now - 24 * 3600 * 1000, now)).toBe("Yesterday");
    expect(formatRelativeTime(now - 3 * 24 * 3600 * 1000, now)).toBe("3 days ago");

    setLocaleSetting("fr");
    expect(formatRelativeTime(now - 30 * 1000, now)).toBe("À l'instant");
    expect(formatRelativeTime(now - 5 * 60 * 1000, now)).toBe("Il y a 5 min");
    expect(formatRelativeTime(now - 3 * 3600 * 1000, now)).toBe("Il y a 3 h");
    expect(formatRelativeTime(now - 24 * 3600 * 1000, now)).toBe("Hier");
    expect(formatRelativeTime(now - 3 * 24 * 3600 * 1000, now)).toBe("Il y a 3 jours");

    setLocaleSetting("zh-CN");
    expect(formatRelativeTime(now - 30 * 1000, now)).toBe("刚刚");
    expect(formatRelativeTime(now - 5 * 60 * 1000, now)).toBe("5 分钟前");
    expect(formatRelativeTime(now - 3 * 3600 * 1000, now)).toBe("3 小时前");
    expect(formatRelativeTime(now - 24 * 3600 * 1000, now)).toBe("昨天");
    expect(formatRelativeTime(now - 3 * 24 * 3600 * 1000, now)).toBe("3 天前");
  });

  it("the start screen names what Open or Import takes, in each language", () => {
    setLocaleSetting("en");
    showWelcomeScreen(
      () => {},
      () => {},
      () => {},
      () => {},
      () => {},
      { dismissable: true },
    );
    const card = [...document.querySelectorAll<HTMLElement>(".welcome-card")].find((c) =>
      c.textContent?.includes("Open or Import a File"),
    ) as HTMLElement;
    // The kinds a newcomer arrives with are on the card; the whole list is its tooltip.
    for (const kind of ["picture", "3D model", "SVG"]) expect(card.textContent).toContain(kind);
    for (const kind of ["STL", "SVG", "DXF"]) expect(card.title).toContain(kind);

    setLocaleSetting("de");
    expect(card.textContent).toContain("Öffnen oder importieren");
    expect(card.textContent).toContain("Bild, 3D-Modell");
    expect(card.title).toContain("SVG oder DXF");

    setLocaleSetting("fr");
    expect(card.textContent).toContain("Ouvrir ou importer");
  });

  it("translates Start Screen (welcome screen) reactively with embedded language menu", () => {
    setLocaleSetting("en");
    showWelcomeScreen(
      () => {},
      () => {},
      () => {},
      () => {},
      () => {},
      { dismissable: true },
    );

    const backdrop = document.querySelector(".welcome-backdrop") as HTMLElement;
    expect(backdrop).not.toBeNull();

    // Verify language switcher button is mounted in header
    const langBtn = backdrop.querySelector(".welcome-lang-wrap .language-menu-btn");
    expect(langBtn).not.toBeNull();

    // Verify English text
    expect(backdrop.textContent).toContain("Start");
    expect(backdrop.textContent).toContain("New Project");
    expect(backdrop.textContent).toContain("Open or Import a File");
    expect(backdrop.textContent).toContain("Examples");
    expect(backdrop.textContent).toContain("Process:");
    expect(backdrop.textContent).toContain("Stock:");

    // Change to French reactively
    setLocaleSetting("fr");
    expect(backdrop.textContent).toContain("Démarrer");
    expect(backdrop.textContent).toContain("Nouveau projet");
    expect(backdrop.textContent).toContain("Ouvrir ou importer");
    expect(backdrop.textContent).toContain("Exemples");
    expect(backdrop.textContent).toContain("Procédé :");
    expect(backdrop.textContent).toContain("Brut :");

    // Change to Chinese reactively
    setLocaleSetting("zh-CN");
    expect(backdrop.textContent).toContain("开始");
    expect(backdrop.textContent).toContain("新建项目");
    expect(backdrop.textContent).toContain("打开或导入文件");
    expect(backdrop.textContent).toContain("示例");
    expect(backdrop.textContent).toContain("加工工艺：");
    expect(backdrop.textContent).toContain("毛坯类型：");

    closeWelcomeScreen();
    expect(document.querySelector(".welcome-backdrop")).toBeNull();
  });

  it("translates New Project dialog reactively across locales", () => {
    setLocaleSetting("en");
    openNewProjectDialog({}, () => {}, { hasWork: true });

    const backdrop = document.getElementById("npd-backdrop") as HTMLElement;
    expect(backdrop).not.toBeNull();
    const titleEl = backdrop.querySelector("h3") as HTMLElement;
    expect(titleEl.textContent).toBe("New Project");
    expect(backdrop.textContent).toContain(
      "Warning · Creating a new project discards the current drawing.",
    );
    expect(backdrop.textContent).toContain("Project name");
    expect(backdrop.textContent).toContain("Stock");
    expect(backdrop.textContent).toContain("Machine type");
    expect(backdrop.textContent).toContain("Create Project");

    // Change to French reactively
    setLocaleSetting("fr");
    expect(titleEl.textContent).toBe("Nouveau projet");
    expect(backdrop.textContent).toContain(
      "Avertissement · La création d'un nouveau projet efface le dessin actuel.",
    );
    expect(backdrop.textContent).toContain("Nom du projet");
    expect(backdrop.textContent).toContain("Brut");
    expect(backdrop.textContent).toContain("Type de machine");
    expect(backdrop.textContent).toContain("Créer le projet");

    // Change to Chinese reactively
    setLocaleSetting("zh-CN");
    expect(titleEl.textContent).toBe("新建项目");
    expect(backdrop.textContent).toContain("警告 · 创建新项目将放弃当前的绘图。");
    expect(backdrop.textContent).toContain("项目名称");
    expect(backdrop.textContent).toContain("毛坯");
    expect(backdrop.textContent).toContain("机床类型");
    expect(backdrop.textContent).toContain("创建项目");

    // Close dialog
    const cancelBtn = backdrop.querySelectorAll(".tp-dialog-footer button")[0] as HTMLButtonElement;
    cancelBtn.click();
    expect(document.getElementById("npd-backdrop")).toBeNull();
  });


  it("translates Privacy & Analytics dialog reactively across locales", () => {
    setLocaleSetting("en");
    showPrivacyDialog();

    const backdrop = document.querySelector(".welcome-backdrop") as HTMLElement;
    expect(backdrop).not.toBeNull();
    const title = backdrop.querySelector("h2") as HTMLElement;
    expect(title.textContent).toBe("Privacy & Analytics");
    expect(backdrop.textContent).toContain("Usage analytics and crash reports");
    expect(backdrop.textContent).toContain("Session replay");
    expect(backdrop.textContent).toContain("Save");

    // Switch to French reactively
    setLocaleSetting("fr");
    expect(title.textContent).toBe("Confidentialité et analytique");
    expect(backdrop.textContent).toContain("Statistiques d'utilisation et rapports de plantage");
    expect(backdrop.textContent).toContain("Relecture de session");
    expect(backdrop.textContent).toContain("Enregistrer");

    // Switch to Chinese reactively
    setLocaleSetting("zh-CN");
    expect(title.textContent).toBe("隐私与分析");
    expect(backdrop.textContent).toContain("使用情况统计与崩溃报告");
    expect(backdrop.textContent).toContain("会话回放");
    expect(backdrop.textContent).toContain("保存");

    // Close
    const closeBtn = backdrop.querySelector(".about-close") as HTMLButtonElement;
    closeBtn.click();
    expect(document.querySelector(".welcome-backdrop")).toBeNull();
  });

  it("translates tool hints reactively across locales", () => {
    setLocaleSetting("en");
    expect(getToolHint("select")).toContain("Drag to move");
    expect(getToolHint("line")).toContain("Click start then end");

    setLocaleSetting("fr");
    expect(getToolHint("select")).toContain("Glisser pour déplacer");
    expect(getToolHint("line")).toContain("Cliquer le début");

    setLocaleSetting("zh-CN");
    expect(getToolHint("select")).toContain("拖拽移动");
    expect(getToolHint("line")).toContain("点击起点后点击终点");
  });

  it("translates status bar solve status and detached dimensions reactively", () => {
    setLocaleSetting("en");
    const overEn = solveStatusLabel(mockSolve({ converged: false, variables: 2, dof: 0 }))!;
    expect(overEn.html).toContain("Over-constrained");
    const underEn = solveStatusLabel(mockSolve({ converged: true, variables: 2, dof: 3 }))!;
    expect(underEn.html).toContain("Under-constrained · <b>3</b> free");
    expect(detachedDimensionLabel(1).text).toContain("1 dimension detached");

    setLocaleSetting("fr");
    const overFr = solveStatusLabel(mockSolve({ converged: false, variables: 2, dof: 0 }))!;
    expect(overFr.html).toContain("Surcontraint");
    const underFr = solveStatusLabel(mockSolve({ converged: true, variables: 2, dof: 3 }))!;
    expect(underFr.html).toContain("Sous-contraint · <b>3</b> libre(s)");
    expect(detachedDimensionLabel(1).text).toContain("1 cote détachée");

    setLocaleSetting("zh-CN");
    const overZh = solveStatusLabel(mockSolve({ converged: false, variables: 2, dof: 0 }))!;
    expect(overZh.html).toContain("过约束");
    const underZh = solveStatusLabel(mockSolve({ converged: true, variables: 2, dof: 3 }))!;
    expect(underZh.html).toContain("欠约束 · <b>3</b> 个自由度");
    expect(detachedDimensionLabel(1).text).toContain("1 个孤立标注");
  });

  it("translates preflight, machine controller, hub, generator, and toolpath dialog keys across locales", () => {
    setLocaleSetting("en");
    expect(t("preflight.title")).toBe("Pre-flight check");
    expect(t("serial.estop")).toBe("STOP");
    expect(t("hub.btnSave")).toBe("Save to rcamhub");
    expect(t("generator.insert")).toBe("Insert");
    expect(t("toolpath.addTitle")).toBe("Add Toolpath");
    expect(t("dialog.discardTitle")).toContain("Discard current drawing?");

    setLocaleSetting("fr");
    expect(t("preflight.title")).toBe("Vérification pré-vol");
    expect(t("serial.estop")).toBe("ARRÊT");
    expect(t("hub.btnSave")).toBe("Enregistrer sur rcamhub");
    expect(t("generator.insert")).toBe("Insérer");
    expect(t("toolpath.addTitle")).toBe("Ajouter une trajectoire");
    expect(t("dialog.discardTitle")).toContain("Abandonner le dessin actuel ?");

    setLocaleSetting("zh-CN");
    expect(t("preflight.title")).toBe("导出前检查");
    expect(t("serial.estop")).toBe("急停");
    expect(t("hub.btnSave")).toBe("保存至 rcamhub");
    expect(t("generator.insert")).toBe("插入");
    expect(t("toolpath.addTitle")).toBe("添加刀路");
    expect(t("dialog.discardTitle")).toContain("放弃当前的绘图？");
  });
});

describe("tPlural — whole sentences per plural form, by the language's own rules", () => {
  it("English: 1 is singular, 0 and 2 are plural", () => {
    setLocaleSetting("en");
    expect(tPlural("statusBar.detachedDimensions", 1)).toBe("1 dimension detached");
    expect(tPlural("statusBar.detachedDimensions", 2)).toBe("2 dimensions detached");
    expect(tPlural("statusBar.detachedDimensions", 0)).toBe("0 dimensions detached");
  });

  it("Spanish: 1 is singular, 0 and 2 are plural", () => {
    setLocaleSetting("es");
    expect(tPlural("statusBar.detachedDimensions", 1)).toBe("1 cota desvinculada");
    expect(tPlural("statusBar.detachedDimensions", 2)).toBe("2 cotas desvinculadas");
    expect(tPlural("statusBar.detachedDimensions", 0)).toBe("0 cotas desvinculadas");
  });

  it("French: 0 and 1 are BOTH singular — so a singular form must say {count}, never a literal 1", () => {
    setLocaleSetting("fr");
    expect(tPlural("statusBar.detachedDimensions", 1)).toBe("1 cote détachée");
    expect(tPlural("statusBar.detachedDimensions", 0)).toBe("0 cote détachée");
    expect(tPlural("statusBar.detachedDimensions", 3)).toBe("3 cotes détachées");
    // No English fragment spliced into French (the bug this helper replaced).
    expect(tPlural("statusBar.detachedDimensions", 2)).not.toMatch(/dimension|\(s\)/);
  });

  it("Chinese: one form, whatever the count", () => {
    setLocaleSetting("zh-CN");
    expect(tPlural("statusBar.detachedDimensions", 1)).toBe("1 个孤立标注");
    expect(tPlural("statusBar.detachedDimensions", 5)).toBe("5 个孤立标注");
  });

  it("no singular form anywhere hard-codes the number 1", () => {
    const walk = (o: unknown, path: string, out: string[]) => {
      if (!o || typeof o !== "object") return;
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        if (k === "one" && typeof v === "string" && /(^|\s|⟳ )1\s/.test(v)) out.push(`${path}.one`);
        walk(v, `${path}.${k}`, out);
      }
    };
    for (const [name, dict] of [
      ["en", en],
      ["es", es],
      ["fr", fr],
      ["de", de],
      ["zh", zh],
    ] as const) {
      const bad: string[] = [];
      walk(dict, name, bad);
      expect(bad, `${name}: use {count} in "one" forms`).toEqual([]);
    }
  });

  it("the detached-dimension label fits the status bar's 28 characters in every language", () => {
    for (const loc of ["en", "es", "fr", "de", "zh-CN"] as const) {
      setLocaleSetting(loc);
      for (const n of [1, 12, 123]) {
        expect(
          tPlural("statusBar.detachedDimensions", n).length,
          `${loc} ${n}`,
        ).toBeLessThanOrEqual(28);
      }
    }
  });
});

describe("one term per concept (the glossary at the top of fr.ts / zh.ts)", () => {
  const values = (o: unknown): string[] =>
    !o || typeof o !== "object"
      ? typeof o === "string"
      ? [o]
      : []
      : Object.values(o as Record<string, unknown>).flatMap(values);
  it("Chinese says 刀路 for toolpath — never 刀具路径, 刀路轨迹, 刀轨 or 添加工序", () => {
    const bad = values(zh).filter((v) => /刀具路径|刀路轨迹|刀轨|添加工序/.test(v));
    expect(bad).toEqual([]);
  });
  it("French says trajectoire for toolpath — never « parcours d'outil »", () => {
    expect(values(fr).filter((v) => /parcours d.outil/i.test(v))).toEqual([]);
  });
  it("Spanish says trayectoria for toolpath — never « ruta de herramienta »", () => {
    expect(values(es).filter((v) => /ruta de herramienta/i.test(v))).toEqual([]);
  });
  it("Stepover is a fraction (0–1), never a length, in every language", () => {
    for (const d of [en, es, fr, de, zh]) {
      // German holds a word joiner after the dash so the label wraps before "(0–1)", not inside it.
      const v = (d.toolpath as unknown as Record<string, string>).stepover.replace(/\u2060/g, "");
      expect(v).toContain("0–1");
      expect(v).not.toContain("{unit}");
    }
  });
});

describe("every tPlural key in the source resolves to real text", () => {
  it("no call renders its raw key (welcome.toolpathCount.other was shown on screen)", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => {
        const p = join(d, f);
        return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
      });
    const keys = new Set<string>();
    for (const f of walk("src")) {
      for (const m of readFileSync(f, "utf8").matchAll(/tPlural\(\s*"([\w.]+)"/g)) keys.add(m[1]);
    }
    expect(keys.size, "control: found tPlural calls").toBeGreaterThan(5);
    for (const loc of ["en", "es", "fr", "de", "zh-CN"] as const) {
      setLocaleSetting(loc);
      for (const k of keys) {
        for (const n of [0, 1, 2, 5]) {
          const out = tPlural(k, n);
          expect(out, `${loc} ${k}(${n})`).not.toContain(k);
        }
      }
    }
  });
});

describe("English labels that other surfaces quote by name", () => {
  it("match the constants the G-code notes and help cite", async () => {
    const { STEEP_PASS_LABEL, VCARVE_FLAT_DEPTH_LABEL } = await import("../src/cam/camTerms");
    const { DITHER_LABELS } = await import("../src/cam/dither");
    const { JOB_KIND_LABELS } = await import("../src/cam/laserJob");
    const { ditherLabel, jobKindLabels } = await import("../src/ui/laserLabels");
    // A relief G-code note tells the user to tick this box by its label.
    expect(en.toolpath.steepPass).toBe(STEEP_PASS_LABEL);
    expect(en.toolpath.vcarveFlatDepth.startsWith(`${VCARVE_FLAT_DEPTH_LABEL} (`)).toBe(true);
    setLocaleSetting("en");
    for (const m of Object.keys(DITHER_LABELS) as (keyof typeof DITHER_LABELS)[]) {
      expect(ditherLabel(m)).toBe(DITHER_LABELS[m]);
    }
    // laserJob's skip reasons name the kind in English; the menu must agree.
    expect(jobKindLabels()).toEqual(JOB_KIND_LABELS);
  });
});

describe("the CAM glossary", () => {
  it("English dictionary text is the CAM_TERMS text (tooltips find their key by it)", async () => {
    const { CAM_TERMS } = await import("../src/cam/camTerms");
    expect(en.camTerms).toEqual(CAM_TERMS);
  });

  it("a glossary tooltip follows the language", async () => {
    const { CAM_TERMS } = await import("../src/cam/camTerms");
    const { termTip } = await import("../src/ui/camBar/dialog/dialogDom");
    setLocaleSetting("fr");
    expect(termTip(CAM_TERMS.vcarveFlatDepth)).toBe(fr.camTerms.vcarveFlatDepth);
    expect(termTip("not a term")).toBe("not a term");
    setLocaleSetting("en");
  });
});

describe("model name tables and their dictionary copies", () => {
  it("English constraint, dimension and corner names match the model tables", async () => {
    const { CONSTRAINT_LABELS } = await import("../src/model/constraints");
    const { CORNER_TYPE_LABELS } = await import("../src/model/entities");
    const { DIM_LABELS, dimLabel } = await import("../src/ui/dimensionLabels");
    const { constraintLabel, cornerTypeLabel } = await import("../src/ui/modelLabels");
    setLocaleSetting("en");
    for (const [k, v] of Object.entries(CONSTRAINT_LABELS)) {
      expect(constraintLabel(k as keyof typeof CONSTRAINT_LABELS), k).toBe(v);
    }
    expect(en.dimensionTypes).toEqual(DIM_LABELS);
    for (const k of Object.keys(DIM_LABELS))
      expect(dimLabel(k as keyof typeof DIM_LABELS)).toBe(DIM_LABELS[k as keyof typeof DIM_LABELS]);
    for (const [k, v] of Object.entries(CORNER_TYPE_LABELS)) {
      expect(cornerTypeLabel(k as keyof typeof CORNER_TYPE_LABELS), k).toBe(v);
    }
    // And every one of them is translated, not falling back.
    setLocaleSetting("fr");
    for (const k of Object.keys(CONSTRAINT_LABELS)) {
      expect(fr.constraints[k as keyof typeof fr.constraints], `fr constraints.${k}`).toBeTruthy();
    }
    expect(dimLabel("diameter")).toBe("Diamètre");
    expect(cornerTypeLabel("round")).toBe("Arrondi");
    setLocaleSetting("en");
  });
});

describe("edit command labels", () => {
  it("the English dictionary says exactly what each command declares", async () => {
    const { EDIT_COMMANDS } = await import("../src/shell/commands");
    const dict = en.commands as Record<string, string>;
    for (const c of EDIT_COMMANDS) {
      if (typeof c.label === "string") expect(dict[c.id], c.id).toBe(c.label);
      if (c.menuLabel) expect(dict[`${c.id}-menu`], `${c.id}-menu`).toBe(c.menuLabel);
    }
  });

  it("a label that depends on state is not overridden by the id's fixed text", async () => {
    const { command } = await import("../src/shell/commands");
    // The label reads only `doc.editingBlock` (a getter on the real document).
    const doc: { editingBlock: string | null } = { editingBlock: "g1" };
    const ctx = { doc } as never;
    for (const [loc, want] of [
      ["en", "Finish Block"],
      ["fr", fr.commands["finish-block"]],
    ] as const) {
      setLocaleSetting(loc);
      expect(labelFor(command("edit-block"), ctx)).toBe(want);
    }
    doc.editingBlock = null;
    expect(labelFor(command("edit-block"), ctx)).toBe(fr.commands["edit-block"]);
    setLocaleSetting("en");
  });
});

describe("tool names and hints", () => {
  it("the English dictionary matches the tool table", async () => {
    const { TOOL_HINTS, TOOLS } = await import("../src/tools/shortcuts");
    const tools = en.tools as Record<string, string>;
    const hints = en.toolHints as Record<string, string>;
    const ids = Object.keys(TOOL_HINTS);
    expect(ids.length, "control: tools found").toBeGreaterThan(10);
    for (const id of ids) {
      expect(hints[id], `toolHints.${id}`).toBe(TOOL_HINTS[id]);
      expect(tools[id], `tools.${id}`).toBe(TOOLS[id].label);
    }
  });
});

describe("layer-job skip reasons", () => {
  it("every skip code and every job kind has its own sentence in each language", () => {
    const codes = ["workholding", "hidden", "allHidden", "empty"];
    const kinds = ["cut", "score", "engrave", "fill"];
    for (const dict of [en, es, fr, de, zh] as Record<string, Record<string, unknown>>[]) {
      for (const c of codes) expect(dict.layerJob[c], c).toBeTruthy();
      for (const k of kinds) expect(dict.layerJob[`wrongKind_${k}`], k).toBeTruthy();
    }
  });
});

describe("headless code stays English", () => {
  it("nothing the CLI, MCP server or G-code worker loads imports the dictionaries", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => {
        const p = join(d, f);
        return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
      });
    const files = ["src/cam", "src/core", "src/model", "src/generators", "cli", "mcp"].flatMap(walk);
    expect(files.length, "control: files scanned").toBeGreaterThan(50);
    const offenders = files.filter((f) => /from\s+["'][./]*\/?i18n["']/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});

describe("G-code block picker", () => {
  it("the English dictionary says what the block catalogue says", async () => {
    const { BLOCK_CATALOGUE } = await import("../src/cam/gcodeGlossary");
    const dict = en.gcodeGlossary as Record<string, Record<string, string>>;
    expect(BLOCK_CATALOGUE.length, "control").toBeGreaterThan(3);
    for (const o of BLOCK_CATALOGUE) {
      const d = dict[o.id];
      expect(d, o.id).toBeTruthy();
      expect(d.label, `${o.id}.label`).toBe(o.label);
      expect(d.blurb, `${o.id}.blurb`).toBe(o.blurb);
      if (o.caution) expect(d.caution, `${o.id}.caution`).toBe(o.caution);
    }
  });
});

describe("generator text", () => {
  it("the English dictionary matches every generator's own name, description, labels and choices", async () => {
    const { allParams, GENERATORS } = await import("../src/generators/index");
    const dict = en.generators as Record<string, Record<string, unknown>>;
    const doc = new CADDocument({ width: 600, height: 400 }, "mm");
    const gens = Object.values(GENERATORS);
    expect(gens.length, "control").toBeGreaterThan(5);
    const fields = new Set<string>();
    for (const g of gens) {
      const d = dict[g.id] as {
        name: string;
        description: string;
        params: Record<string, string>;
        choices?: Record<string, Record<string, string>>;
      };
      expect(d, g.id).toBeTruthy();
      expect(d.name, `${g.id}.name`).toBe(g.name);
      expect(d.description, `${g.id}.description`).toBe(g.description);
      // Every field it can ask for, not only those of its default build.
      for (const p of allParams(doc, g)) {
        const words = d.params[p.labelKey ?? p.name]?.replace(/\{(\w+)\}/g, (_, k) => String(p.labelParams?.[k]));
        expect(words, `${g.id}.params.${p.name}`).toBe(p.label ?? p.name);
        fields.add(p.name);
        for (const c of p.choices ?? []) {
          expect(d.choices?.[p.name]?.[String(c.value)], `${g.id}.choices.${p.name}.${c.value}`).toBe(c.label);
        }
      }
    }
    // Control: fields that only appear once another is answered were among them.
    for (const f of ["shelfAt1", "tSlotInset", "holeDiameter"]) expect(fields, f).toContain(f);
  });
});

describe("part names", () => {
  it("the English dictionary says what the generators say, and every language has each one", async () => {
    const { PART_NAMES } = await import("../src/generators/partNames");
    expect(PART_NAMES.length, "control").toBeGreaterThan(10);
    for (const [, id, text] of PART_NAMES) {
      expect((en.partNames as Record<string, string>)[id], id).toBe(text);
      for (const dict of [es, fr, de, ja, zh] as Record<string, Record<string, unknown>>[]) {
        expect(dict.partNames[id], id).toBeTruthy();
      }
    }
  });
});

describe("generator notes", () => {
  it("every note key a generator uses exists in each language", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const used = new Set<string>();
    for (const f of readdirSync("src/generators")) {
      if (!f.endsWith(".ts")) continue;
      for (const m of readFileSync(`src/generators/${f}`, "utf8").matchAll(/key: "(\w+)"/g)) used.add(m[1]);
    }
    expect(used.size, "control").toBeGreaterThan(15);
    for (const dict of [en, es, fr, de, zh] as Record<string, Record<string, unknown>>[]) {
      for (const k of used) expect(dict.generatorNotes[k], k).toBeTruthy();
    }
  });

  it("the English template reproduces the generator's own sentence, and Spanish/French/Chinese replace it", async () => {
    const { GENERATORS, stockDatum } = await import("../src/generators/index");
    const { Sketch } = await import("../src/generators/sketch");
    const { noteText } = await import("../src/ui/generatorLabels");
    const doc = new CADDocument({ width: 600, height: 400 }, "mm");
    const cases: [string, Record<string, number>][] = [
      ["spur-gear", { teeth: 10 }],
      ["kumiko-asanoha", {}],
      ["finger-box", { jointClearance: 0.2 }],
      ["clamp", {}],
      ["box-joint", { fingers: 5, jointClearance: 0.1 }],
      ["finger-box", { length: 60, width: 60, thickness: 40 }],
      ["drawer", { openingWidth: 40 }],
      ["drawer", { joinery: 0, fingerWidth: 2, jointClearance: 5 }],
      ["drawer", { joinery: 1 }],
      ["drawer", { joinery: 1, rabbetSize: 1, rabbetDepth: 15 }],
      ["drawer", { joinery: 2 }],
      ["drawer", { joinery: 2, holeInset: 70 }],
      ["sliding-box", {}],
      ["cabinet-shelf", {}],
      ["cabinet-shelf", { shelfPlacement: 1, shelfAt1: 200, shelfAt2: 201 }],
      ["cabinet-shelf", { shelfSetback: 10 }],
      ["cross-lap", {}],
      ["finger-fit-test", { maxClearance: 5 }],
      ["cross-lap", { crosswise: 12 }],
      ["cross-lap", { thickness: 110 }],
      ["bolted-joint", { boltLength: 20, fromEnd: 4 }],
      ["bolted-joint", { boltLength: 90 }],
      ["hardware-holes", { holeUse: 2 }],
      ["hardware-holes", { holeUse: 3 }],
      ["hardware-holes", { holeUse: 2, recessDiameter: 4 }],
      ["hardware-holes", { holeUse: 2, recessDepth: 400, holeLayout: 1, spacingX: 5 }],
      ["hardware-holes", { holeUse: 5, hingeEdge: 0, cupDepth: 400, hingeSpacing: 5 }],
      ["hardware-holes", { holeUse: 6 }],
      ["hardware-holes", { holeUse: 7 }],
      ["spoilboard-grid", { tSlotWidth: 19 }],
      ["spoilboard-grid", { tSlotWidth: 19, tSlotLayout: 2, gridWidth: 600, gridHeight: 400 }],
    ];
    let seen = 0;
    for (const [id, params] of cases) {
      const s = new Sketch({ params, flatten: () => [], stock: stockDatum(doc), displayUnit: "mm" });
      GENERATORS[id].build(s);
      for (const n of s.noteMessages) {
        expect(n.key, `${id}: "${n.text}" has no key`).toBeTruthy();
        setLocaleSetting("en");
        expect(noteText(n), `${id}.${n.key}`).toBe(n.text);
        setLocaleSetting("es");
        expect(noteText(n), `${id}.${n.key} es`).not.toBe(n.text);
        setLocaleSetting("fr");
        expect(noteText(n), `${id}.${n.key} fr`).not.toBe(n.text);
        setLocaleSetting("zh-CN");
        expect(noteText(n), `${id}.${n.key} zh`).not.toBe(n.text);
        seen++;
      }
    }
    setLocaleSetting("en");
    expect(seen, "control: notes produced").toBeGreaterThan(5);
  });
});

describe("shortcut overlay and open-file text", () => {
  it("the English dictionary says what the overlay's own tables say", async () => {
    const { EDITING_KEYS, CONSTRAINT_KEYS_HELP } = await import("../src/ui/shortcutOverlay");
    const d = en.shortcuts as Record<string, string>;
    EDITING_KEYS.forEach(([keys, action], i) => {
      expect(d[`edit${i}`], `edit${i}`).toBe(action);
      if (d[`editKey${i}`] !== undefined) expect(d[`editKey${i}`], `editKey${i}`).toBe(keys);
    });
    CONSTRAINT_KEYS_HELP.forEach(([, action], i) => {
      expect(d[`con${i}`], `con${i}`).toBe(action);
    });
  });

  it("openFile's English defaults match the dictionary", async () => {
    const { OPEN_FILE_TEXT_EN } = await import("../src/io/fileio");
    const { localizedOpenFileText } = await import("../src/ui/fileText");
    setLocaleSetting("en");
    expect(localizedOpenFileText()).toEqual(OPEN_FILE_TEXT_EN);
  });
});

describe("example names and descriptions", () => {
  it("are keyed by file stem, match the examples, and resolve in Spanish, French, and Chinese", async () => {
    const { getExamples } = await import("../src/io/examples");
    const dict = en.examples as Record<string, { name: string; description?: string }>;
    const exs = getExamples();
    expect(exs.length, "control").toBeGreaterThan(10);
    for (const ex of exs) {
      const stem = (ex.filename ?? "").replace(/\.rcam$/i, "");
      expect(dict[stem]?.name, `${stem}.name`).toBe(ex.name);
      if (ex.description) expect(dict[stem]?.description, `${stem}.description`).toBe(ex.description);
    }
    // The lookup the welcome card makes. A key containing ".rcam" never
    // resolved, because t() splits keys on "." — every card stayed English.
    setLocaleSetting("es");
    expect(t("examples.bolt-circle.name")).toBe(es.examples["bolt-circle"].name);
    expect(t("examples.bolt-circle.name")).not.toBe(en.examples["bolt-circle"].name);
    setLocaleSetting("fr");
    expect(t("examples.bolt-circle.name")).toBe(fr.examples["bolt-circle"].name);
    expect(t("examples.bolt-circle.name")).not.toBe(en.examples["bolt-circle"].name);
    setLocaleSetting("zh-CN");
    expect(t("examples.bolt-circle.name")).toBe(zh.examples["bolt-circle"].name);
    expect(t("examples.bolt-circle.name")).not.toBe(en.examples["bolt-circle"].name);
    setLocaleSetting("en");
  });
});

describe("German plural forms", () => {
  it("German: 1 is singular, 0 and 2 are plural", () => {
    setLocaleSetting("de");
    expect(tPlural("statusBar.detachedDimensions", 1)).toBe("1 Bemaßung gelöst");
    expect(tPlural("statusBar.detachedDimensions", 0)).toBe("0 Bemaßungen gelöst");
    expect(tPlural("statusBar.detachedDimensions", 2)).toBe("2 Bemaßungen gelöst");
  });
});
