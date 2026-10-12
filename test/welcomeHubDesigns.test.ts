// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import { getExamples } from "../src/io/examples";
import { HUB_AUTH_CHANGED } from "../src/io/hubAuth";
import type { MyDesignSummary, MyDesignsResult, SignInResult } from "../src/io/rcamhub";
import { setLocaleSetting } from "../src/i18n";

/**
 * "Your designs" on the start screen.
 *
 * The rules worth pinning are about WHO SEES IT, because the cost of getting that
 * wrong lands on the people least able to afford it: a first-time visitor must not
 * meet a sign-in prompt (they have nothing on rcamhub, and this is where people
 * already leave), a returning user should be offered one only where signing in can
 * actually work, and anyone already signed in sees their designs wherever they are.
 */

const state = {
  tokens: false,
  available: true,
  list: vi.fn<(limit?: number) => Promise<MyDesignsResult>>(),
  signIn: vi.fn<() => Promise<SignInResult>>(),
};

vi.mock("../src/io/hubAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/io/hubAuth")>()),
  loadTokens: () => (state.tokens ? { accessToken: "a", refreshToken: "r", expiresAt: 0 } : null),
  hubSignInAvailableHere: () => state.available,
}));
vi.mock("../src/io/rcamhub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/io/rcamhub")>()),
  listMyDesigns: (limit?: number) => state.list(limit),
  signInToHub: () => state.signIn(),
  hubIdentity: async () => ({ username: "jenni", displayName: null }),
}));

const { showWelcomeScreen, closeWelcomeScreen } = await import("../src/ui/welcomeScreen");

const example = getExamples()[0].file;
const design = (n: number, over: Partial<MyDesignSummary> = {}): MyDesignSummary => ({
  slug: `design-${n}`,
  title: `Design ${n}`,
  status: n % 2 ? "draft" : "published",
  updatedAt: new Date(Date.now() - n * 3_600_000).toISOString(),
  thumbnailSvg: '<svg viewBox="0 0 10 10" stroke="currentColor"><circle cx="5" cy="5" r="2"/></svg>',
  ...over,
});
const listOf = (...designs: MyDesignSummary[]): MyDesignsResult => ({
  ok: true,
  username: "jenni",
  designs,
});

function setRecents(n: number) {
  const rows = Array.from({ length: n }, (_, i) => ({
    name: `Recent ${i + 1}`,
    savedAt: Date.now() - (i + 1) * 86_400_000,
    data: example,
  }));
  localStorage.setItem(StorageKeys.recents, JSON.stringify(rows));
}

let openHub: ReturnType<typeof vi.fn<(d: MyDesignSummary) => Promise<boolean>>>;

function open(withHub = true) {
  showWelcomeScreen(
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    withHub ? { onOpenHubDesign: openHub } : {},
  );
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
/** The last heading in the Start column: Recent / rcamhub (the first is "Start"). */
const lastTitle = () =>
  [...document.querySelectorAll(".welcome-section--start .welcome-section-title")].at(-1)?.textContent;
const tab = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".welcome-tab")].find((b) => b.textContent === name);

beforeEach(() => {
  closeWelcomeScreen();
  document.body.innerHTML = "";
  localStorage.clear();
  setLocaleSetting("en");
  state.tokens = false;
  state.available = true;
  state.list = vi.fn(async () => listOf());
  state.signIn = vi.fn(async () => ({ ok: false, reason: "cancelled" }) as SignInResult);
  openHub = vi.fn(async () => true);
});
afterEach(() => {
  closeWelcomeScreen();
});

describe("who sees the rcamhub tab", () => {
  test("a first-time visitor sees nothing, even where signing in could work", () => {
    open();
    expect(q(".welcome-tabs")).toBeNull();
    expect(q(".welcome-hub-panel")).toBeNull();
    expect(state.list).not.toHaveBeenCalled();
  });

  test("a returning user is offered it where signing in can work — and no request is made", () => {
    setRecents(2);
    open();
    expect(q(".welcome-tabs")).not.toBeNull();
    expect(tab("Recent")?.getAttribute("aria-selected")).toBe("true");
    expect(q(".welcome-recents")?.hidden).toBe(false);
    expect(q(".welcome-hub-panel")?.hidden).toBe(true);
    expect(state.list, "nothing is fetched until the tab is chosen").not.toHaveBeenCalled();
  });

  test("a returning user where signing in cannot work (an unregistered address) is not", () => {
    setRecents(2);
    state.available = false;
    open();
    expect(q(".welcome-tabs")).toBeNull();
    expect(lastTitle()).toBe("Recent"); // the plain heading, as before
  });

  test("anyone already signed in sees it, wherever this runs", () => {
    state.tokens = true;
    state.available = false;
    setRecents(1);
    open();
    expect(q(".welcome-tabs")).not.toBeNull();
  });

  test("a caller that does not provide the opener has no tab at all", () => {
    setRecents(2);
    state.tokens = true;
    open(false);
    expect(q(".welcome-tabs")).toBeNull();
    expect(q(".welcome-hub-panel")).toBeNull();
  });
});

describe("signed in", () => {
  beforeEach(() => {
    state.tokens = true;
  });

  test("with no recents the list is the section, under its own heading, loaded at once", async () => {
    state.list = vi.fn(async () => listOf(design(1), design(2)));
    open();
    expect(q(".welcome-tabs")).toBeNull();
    expect(lastTitle()).toBe("rcamhub");
    await vi.waitFor(() => expect(document.querySelectorAll(".welcome-hub-panel .welcome-recent-item")).toHaveLength(2));
    expect(state.list).toHaveBeenCalledWith(5);
  });

  test("with recents it waits to be asked, then loads once", async () => {
    setRecents(3);
    state.list = vi.fn(async () => listOf(design(1)));
    open();
    expect(state.list).not.toHaveBeenCalled();
    tab("rcamhub")!.click();
    await vi.waitFor(() => expect(q(".welcome-hub-panel .welcome-recent-item")).not.toBeNull());
    expect(q(".welcome-recents")?.hidden).toBe(true);
    tab("Recent")!.click();
    tab("rcamhub")!.click();
    expect(state.list).toHaveBeenCalledTimes(1);
  });

  test("rows show the title, its status and when — and the thumbnail as an image, never as markup", async () => {
    state.list = vi.fn(async () => listOf(design(2, { title: "Bracket" })));
    open();
    await vi.waitFor(() => expect(q(".welcome-hub-panel .welcome-recent-item")).not.toBeNull());
    const row = q(".welcome-hub-panel .welcome-recent-item")!;
    expect(row.querySelector(".welcome-recent-name")?.textContent).toBe("Bracket");
    expect(row.querySelector(".welcome-recent-meta")?.textContent).toMatch(/^published · /);
    const img = row.querySelector<HTMLImageElement>(".welcome-recent-thumb img")!;
    expect(img.src.startsWith("data:image/svg+xml")).toBe(true);
    const svg = decodeURIComponent(img.src.split(",")[1]);
    expect(svg, "currentColor would draw black on this screen").not.toContain("currentColor");
    expect(row.querySelector(".welcome-recent-thumb svg"), "server markup must not be injected").toBeNull();
  });

  test("a thumbnail with no namespace is given one — a bare SVG image is otherwise broken", async () => {
    const bare = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="2"/></svg>';
    const declared = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="2"/></svg>';
    state.list = vi.fn(async () =>
      listOf(design(1, { thumbnailSvg: bare }), design(2, { thumbnailSvg: declared })),
    );
    open();
    await vi.waitFor(() => expect(document.querySelectorAll(".welcome-hub-panel img")).toHaveLength(2));
    const [a, b] = [...document.querySelectorAll<HTMLImageElement>(".welcome-hub-panel img")].map((i) =>
      decodeURIComponent(i.src.split(",")[1]),
    );
    expect(a).toContain('xmlns="http://www.w3.org/2000/svg"');
    // And one that already declares it is left alone, not declared twice.
    expect(b.match(/xmlns=/g)).toHaveLength(1);
  });

  test("a design with no thumbnail still gets a placeholder", async () => {
    state.list = vi.fn(async () => listOf(design(1, { thumbnailSvg: null })));
    open();
    await vi.waitFor(() => expect(q(".welcome-hub-panel .welcome-recent-thumb--empty")).not.toBeNull());
  });

  test("'see all' goes to the maker's page on the hub, in a new tab", async () => {
    state.list = vi.fn(async () => listOf(design(1)));
    open();
    await vi.waitFor(() => expect(q(".welcome-hub-all")).not.toBeNull());
    const a = q<HTMLAnchorElement>(".welcome-hub-all")!;
    expect(a.getAttribute("href")).toMatch(/\/u\/jenni$/);
    expect(a.textContent).toBe("See all ↗"); // short: the heading row is narrow
    expect(a.title).toContain("rcamhub");
    expect(a.target).toBe("_blank");
    expect(a.rel).toContain("noopener");
  });

  test("empty, error with a way to retry, and a hub too old for this feature", async () => {
    state.list = vi.fn(async () => listOf());
    open();
    await vi.waitFor(() => expect(q(".welcome-hub-panel")?.textContent).toContain("Nothing here yet"));

    closeWelcomeScreen();
    document.body.innerHTML = "";
    state.list = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: "error" })
      .mockResolvedValueOnce(listOf(design(1)));
    open();
    await vi.waitFor(() => expect(q(".welcome-hub-retry")).not.toBeNull());
    q(".welcome-hub-retry")!.click();
    await vi.waitFor(() => expect(q(".welcome-hub-panel .welcome-recent-item")).not.toBeNull());

    closeWelcomeScreen();
    document.body.innerHTML = "";
    setRecents(2);
    state.list = vi.fn(async () => ({ ok: false, reason: "unavailable" }) as MyDesignsResult);
    open();
    tab("rcamhub")!.click();
    await vi.waitFor(() => expect(q(".welcome-tabs")).toBeNull());
    // Back to the start screen as it was before this feature: a plain heading and the list.
    expect(lastTitle()).toBe("Recent");
    expect(q(".welcome-recents")?.hidden).toBe(false);
    expect(q(".welcome-hub-panel")).toBeNull();
  });
});

describe("opening a design", () => {
  beforeEach(() => {
    state.tokens = true;
    state.list = vi.fn(async () => listOf(design(1), design(2)));
  });

  test("closes the start screen once — and only once — it has opened", async () => {
    open();
    await vi.waitFor(() => expect(document.querySelectorAll(".welcome-hub-panel .welcome-recent-item")).toHaveLength(2));
    q<HTMLElement>('.welcome-hub-panel [data-slug="design-2"]')!.click();
    expect(openHub).toHaveBeenCalledWith(expect.objectContaining({ slug: "design-2" }));
    await vi.waitFor(() => expect(q(".welcome-backdrop")).toBeNull());
  });

  test("when it does not open, the start screen stays and the row is back to normal", async () => {
    openHub.mockResolvedValue(false);
    open();
    await vi.waitFor(() => expect(q(".welcome-hub-panel .welcome-recent-item")).not.toBeNull());
    const row = q<HTMLElement>(".welcome-hub-panel .welcome-recent-item")!;
    const before = row.querySelector(".welcome-recent-meta")!.textContent;
    row.click();
    expect(row.classList.contains("is-opening")).toBe(true);
    expect(row.querySelector(".welcome-recent-meta")!.textContent).toBe("Opening…");
    await vi.waitFor(() => expect(row.classList.contains("is-opening")).toBe(false));
    expect(row.querySelector(".welcome-recent-meta")!.textContent).toBe(before);
    expect(q(".welcome-backdrop")).not.toBeNull();
  });

  test("a second click while one is opening does nothing", async () => {
    let finish: (v: boolean) => void = () => {};
    openHub.mockImplementation(() => new Promise<boolean>((r) => (finish = r)));
    open();
    await vi.waitFor(() => expect(q(".welcome-hub-panel .welcome-recent-item")).not.toBeNull());
    const row = q<HTMLElement>(".welcome-hub-panel .welcome-recent-item")!;
    row.click();
    row.click();
    expect(openHub).toHaveBeenCalledTimes(1);
    finish(false);
  });
});

describe("signing in from the tab", () => {
  beforeEach(() => {
    setRecents(2);
  });

  test("a returning user, signed out, gets one clear row — and it asks for the popup straight from the click", async () => {
    open();
    tab("rcamhub")!.click();
    const row = q<HTMLElement>(".welcome-hub-signin")!;
    expect(row.textContent).toContain("Sign in to see your designs");
    row.click();
    // Synchronously: anything awaited before the popup opens spends the user
    // gesture and the browser's popup blocker eats the window.
    expect(state.signIn).toHaveBeenCalledTimes(1);
  });

  test("on success it fills the tab with their designs", async () => {
    state.signIn.mockImplementation(async () => {
      state.tokens = true;
      return { ok: true, identity: { username: "jenni", displayName: null } };
    });
    state.list = vi.fn(async () => listOf(design(1)));
    open();
    tab("rcamhub")!.click();
    q<HTMLElement>(".welcome-hub-signin")!.click();
    await vi.waitFor(() => expect(q(".welcome-hub-panel .welcome-recent-item")).not.toBeNull());
    expect(state.list).toHaveBeenCalled();
  });

  test("each way it can fail is said in a sentence, and it can be tried again", async () => {
    open();
    tab("rcamhub")!.click();
    for (const [reason, text] of [
      ["blocked", "blocked the sign-in window"],
      ["cancelled", "window closed"],
      ["denied", "Not now"],
    ] as const) {
      state.signIn.mockResolvedValueOnce({ ok: false, reason } as SignInResult);
      q<HTMLElement>(".welcome-hub-signin")!.click();
      await vi.waitFor(() => expect(q(".welcome-hub-signin-note")?.textContent).toContain(text));
    }
    expect(state.signIn).toHaveBeenCalledTimes(3);
  });

  test("signing in or out elsewhere changes what the tab shows", async () => {
    state.tokens = true;
    state.list = vi.fn(async () => listOf(design(1)));
    open();
    tab("rcamhub")!.click();
    await vi.waitFor(() => expect(q(".welcome-hub-panel .welcome-recent-item")).not.toBeNull());

    state.tokens = false;
    window.dispatchEvent(new Event(HUB_AUTH_CHANGED));
    await vi.waitFor(() => expect(q(".welcome-hub-signin")).not.toBeNull());
  });
});

describe("the strip and the language", () => {
  test("it is relabelled when the language changes", async () => {
    setRecents(1);
    state.tokens = true;
    open();
    expect(tab("Recent")).toBeDefined();
    setLocaleSetting("fr");
    expect(tab("Récents") ?? tab("Récent")).toBeDefined();
    expect(tab("rcamhub")).toBeDefined();
  });

  test("closing the start screen stops it listening for sign-in changes", async () => {
    state.tokens = true;
    state.list = vi.fn(async () => listOf(design(1)));
    open();
    await vi.waitFor(() => expect(state.list).toHaveBeenCalledTimes(1));
    // A late sign-in event must not reload a screen that is gone — and the listener
    // itself must go: the "disposed" flag alone would make a leaked one invisible,
    // and one per start screen opened is a listener per File > Start Screen.
    const remove = vi.spyOn(window, "removeEventListener");
    closeWelcomeScreen();
    expect(remove).toHaveBeenCalledWith(HUB_AUTH_CHANGED, expect.any(Function));
    window.dispatchEvent(new Event(HUB_AUTH_CHANGED));
    await new Promise((r) => setTimeout(r, 20));
    expect(state.list).toHaveBeenCalledTimes(1);
    remove.mockRestore();
  });
});
