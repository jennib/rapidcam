/**
 * Where plugins come from besides a picked `.js` file: ZIP packages, the
 * curated list (public/plugins/index.json) and newer releases of an installed
 * plugin. Network access is a fake `fetch`; the plugin files run in the Node
 * sandbox (cli/pluginVm.ts), which shares every check with the browser's.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { vmPluginSandbox } from "../cli/pluginVm";
import { UnzipError, unzipText } from "../src/io/unzip";
import { zipStore } from "../src/io/zip";
import { checkManifest, PluginDefinitionError } from "../src/plugins/definition";
import { PluginInstallError, PluginManager } from "../src/plugins/manager";
import { readPluginPackage } from "../src/plugins/package";
import { memoryPluginStore, type StoredPlugin } from "../src/plugins/store";
import {
  type CatalogEntry,
  downloadPluginFile,
  type FetchLike,
  findUpdates,
  listedFor,
  parseCatalog,
  PLUGIN_CHECK_INTERVAL_MS,
  PluginUpdates,
  repositoryUpdate,
} from "../src/plugins/updates";

// ── A ZIP writer for the cases zipStore cannot make ───────────────────────────

interface ZipFile {
  name: string;
  data: string | Buffer;
  /** Deflate it (method 8) rather than store it. */
  deflate?: boolean;
  /** Sizes and CRC after the data, zeros in the local header (flag bit 3). */
  descriptor?: boolean;
  /** Claim this unpacked size in the central directory. */
  claimSize?: number;
  encrypted?: boolean;
}

function makeZip(files: ZipFile[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, "utf8");
    const body = f.deflate ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const flags = 0x0800 | (f.descriptor ? 0x0008 : 0) | (f.encrypted ? 0x0001 : 0);
    const method = f.deflate ? 8 : 0;
    const size = f.claimSize ?? raw.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(f.descriptor ? 0 : crc, 14);
    lh.writeUInt32LE(f.descriptor ? 0 : body.length, 18);
    lh.writeUInt32LE(f.descriptor ? 0 : size, 22);
    lh.writeUInt16LE(name.length, 26);
    const parts = [lh, name, body];
    if (f.descriptor) {
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(crc, 4);
      dd.writeUInt32LE(body.length, 8);
      dd.writeUInt32LE(size, 12);
      parts.push(dd);
    }
    const local = Buffer.concat(parts);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(size, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

const FLANGE = readFileSync("public/plugins/example-flange.js", "utf8");

function pluginFile(version = "1.0.0", extra = ""): string {
  return `definePlugin({
  id: "test.p", name: "Test", version: "${version}", ${extra}
  generators: [{ id: "g", name: "G", description: "test", build(s) { return [s.circle({ x: 0, y: 0 }, 5)]; } }],
});`;
}

describe("unzipText", () => {
  test("reads stored and deflated files, and folders are left out", async () => {
    const zip = makeZip([
      { name: "pkg/", data: "" },
      { name: "pkg/a.txt", data: "stored" },
      { name: "pkg/b.txt", data: "deflated ".repeat(50), deflate: true },
    ]);
    const files = await unzipText(zip, 1_000_000);
    expect([...files.keys()]).toEqual(["pkg/a.txt", "pkg/b.txt"]);
    expect(files.get("pkg/b.txt")).toBe("deflated ".repeat(50));
  });

  // The local header holds zeros when the writer streamed (flag bit 3); a reader
  // walking local headers reads empty files. The central directory has the sizes.
  test("reads a zip whose sizes come after the data (a data descriptor)", async () => {
    const zip = makeZip([{ name: "plugin.js", data: FLANGE, deflate: true, descriptor: true }]);
    expect((await unzipText(zip, 1_000_000)).get("plugin.js")).toBe(FLANGE);
  });

  test("reads what this app's own zip writer makes", async () => {
    const zip = zipStore([{ name: "plugin.js", data: "x" }]);
    expect((await unzipText(zip, 100)).get("plugin.js")).toBe("x");
  });

  test("refuses what it cannot read faithfully", async () => {
    await expect(unzipText(new TextEncoder().encode("not a zip at all, just text"), 100)).rejects.toThrow(UnzipError);
    await expect(unzipText(makeZip([{ name: "a", data: "x", encrypted: true }]), 100)).rejects.toThrow(/encrypted/);
    await expect(unzipText(makeZip([{ name: "a.txt", data: "abc", claimSize: 99 }]), 1000)).rejects.toThrow(/damaged/);
  });

  test("a zip bomb is stopped by what it inflates to, not what it claims", async () => {
    const bomb = makeZip([{ name: "big.txt", data: Buffer.alloc(5_000_000, 0x41), deflate: true, claimSize: 10 }]);
    expect(bomb.length).toBeLessThan(50_000);
    await expect(unzipText(bomb, 1_000_000)).rejects.toThrow(/more than it may/);
  });

  test("the claimed total is capped too", async () => {
    const zip = makeZip([
      { name: "a.txt", data: "x".repeat(600) },
      { name: "b.txt", data: "x".repeat(600) },
    ]);
    await expect(unzipText(zip, 1000)).rejects.toThrow(/more than it may/);
  });
});

describe("readPluginPackage", () => {
  const enc = (s: string) => new TextEncoder().encode(s);

  test("a lone .js file is the plugin", async () => {
    expect(await readPluginPackage(enc(FLANGE))).toEqual({ source: FLANGE });
  });

  test("a package: plugin.js and its README, at the top or inside one folder", async () => {
    for (const dir of ["", "acme.star/"]) {
      const pkg = await readPluginPackage(
        makeZip([
          { name: `${dir}plugin.js`, data: FLANGE, deflate: true },
          { name: `${dir}README.md`, data: "# Star\nHow to use it." },
          { name: `${dir}helpers.txt`, data: "not code" },
        ]),
      );
      expect(pkg.source).toBe(FLANGE);
      expect(pkg.readme).toBe("# Star\nHow to use it.");
    }
  });

  test("the only .js file is the plugin when none is named plugin.js", async () => {
    const pkg = await readPluginPackage(makeZip([{ name: "star.js", data: FLANGE }]));
    expect(pkg.source).toBe(FLANGE);
    expect(pkg.readme).toBeUndefined();
  });

  test("macOS's __MACOSX copies are not a second plugin file", async () => {
    const pkg = await readPluginPackage(
      makeZip([
        { name: "star/star.js", data: FLANGE },
        { name: "__MACOSX/star/._star.js", data: "resource fork" },
        { name: "star/._star.js", data: "resource fork" },
      ]),
    );
    expect(pkg.source).toBe(FLANGE);
  });

  test("a package with no plugin file, or two and neither named plugin.js, is refused", async () => {
    await expect(readPluginPackage(makeZip([{ name: "README.md", data: "hi" }]))).rejects.toThrow(/no plugin\.js/);
    await expect(
      readPluginPackage(
        makeZip([
          { name: "a.js", data: "1" },
          { name: "b.js", data: "2" },
        ]),
      ),
    ).rejects.toThrow(/more than one plugin file/);
    await expect(readPluginPackage(makeZip([{ name: "a/b/plugin.js", data: FLANGE }]))).rejects.toThrow(PluginInstallError);
  });

  test("an unreadable zip says so, as an install error", async () => {
    const broken = makeZip([{ name: "plugin.js", data: FLANGE }]).slice(0, 60);
    await expect(readPluginPackage(broken)).rejects.toThrow(/the ZIP cannot be read/);
  });
});

describe("the repository field", () => {
  const base = { id: "a.b", name: "N", version: "1", generators: [{ id: "g", name: "G", description: "d" }] };
  test("owner/name is kept", () => {
    expect(checkManifest({ ...base, repository: "acme/star-plate" }).repository).toBe("acme/star-plate");
  });
  test("anything that is not a GitHub owner/name is refused", () => {
    for (const bad of ["acme", "https://github.com/acme/x", "acme/x/y", "-acme/x", "acme/..", "acme/x y"]) {
      expect(() => checkManifest({ ...base, repository: bad }), bad).toThrow(PluginDefinitionError);
    }
  });
});

// ── The list and updates ──────────────────────────────────────────────────────

const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const BASE = "https://rapidcam.app/plugins/index.json";

function entry(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "acme.star",
    name: "Star",
    author: "Acme",
    description: "A star",
    tier: "community",
    version: "1.2.0",
    url: "https://cdn.jsdelivr.net/gh/acme/star@v1.2.0/plugin.js",
    sha256: "a".repeat(64),
    repository: "acme/star",
    ...over,
  };
}

describe("parseCatalog", () => {
  test("keeps good entries and resolves an official file against the list's address", () => {
    const list = parseCatalog(
      { plugins: [entry(), entry({ id: "rc.door", tier: "official", url: "/plugins/door.js", repository: undefined })] },
      BASE,
    );
    expect(list.map((e) => e.id)).toEqual(["acme.star", "rc.door"]);
    expect(list[1].url).toBe("https://rapidcam.app/plugins/door.js");
  });

  // One bad pull request must not empty everyone's Browse tab.
  test("drops an entry that breaks a rule, and only that entry", () => {
    const bad = [
      entry({ url: "https://evil.example/plugin.js" }), // not jsDelivr at a tag
      entry({ url: "https://cdn.jsdelivr.net/gh/acme/star/plugin.js" }), // no tag: not immutable
      entry({ url: "/plugins/../secrets.js" }),
      entry({ sha256: "abc" }),
      entry({ tier: "featured" }),
      entry({ id: "Not An Id" }),
      entry({ repository: "not a repo" }),
      entry({ version: "" }),
    ];
    const list = parseCatalog({ plugins: [...bad, entry({ id: "ok.one" }), entry({ id: "ok.one" })] }, BASE);
    expect(list.map((e) => e.id)).toEqual(["ok.one"]);
  });

  test("a file that is not a list at all is an error", () => {
    expect(() => parseCatalog({ nope: 1 }, BASE)).toThrow(/not in the expected form/);
  });
});

/** A fake network: url → body (string) or status (number). Records every request. */
function fakeFetch(routes: Record<string, string | number | object>): FetchLike & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const r = routes[url];
    if (r === undefined || typeof r === "number") return new Response("no", { status: typeof r === "number" ? r : 404 });
    return new Response(typeof r === "string" ? r : JSON.stringify(r), { status: 200 });
  }) as FetchLike & { calls: string[] };
  f.calls = calls;
  return f;
}

const stored = (manifest: Partial<StoredPlugin["manifest"]>): StoredPlugin => ({
  manifest: { id: "acme.star", name: "Star", version: "1.0.0", generators: [], ...manifest },
  source: "",
  installedAt: 0,
});

const RELEASES = "https://api.github.com/repos/acme/star/releases/latest";

describe("repositoryUpdate", () => {
  test("a newer release is offered as plugin.js at its tag, through jsDelivr", async () => {
    const f = fakeFetch({ [RELEASES]: { tag_name: "v1.3.0", html_url: "https://github.com/acme/star/releases/tag/v1.3.0", body: "Fixes" } });
    const u = await repositoryUpdate(f, { id: "acme.star", version: "1.2.0", repository: "acme/star" });
    expect(u).toEqual({
      id: "acme.star",
      version: "1.3.0",
      url: "https://cdn.jsdelivr.net/gh/acme/star@v1.3.0/plugin.js",
      pageUrl: "https://github.com/acme/star/releases/tag/v1.3.0",
      notes: "Fixes",
    });
  });

  test("the same, an older, or an odd tag is no update", async () => {
    for (const tag of ["v1.2.0", "1.1.9", "nightly", "v2.0.0/../x"]) {
      const f = fakeFetch({ [RELEASES]: { tag_name: tag } });
      expect(await repositoryUpdate(f, { id: "acme.star", version: "1.2.0", repository: "acme/star" }), tag).toBeNull();
    }
    expect(await repositoryUpdate(fakeFetch({ [RELEASES]: 403 }), { id: "x", version: "1", repository: "acme/star" })).toBeNull();
  });
});

describe("findUpdates: where an installed plugin's next file may come from", () => {
  const listed: CatalogEntry[] = parseCatalog({ plugins: [entry()] }, BASE);

  test("a listed plugin is updated from the list, and its repository is never asked", async () => {
    const f = fakeFetch({ [RELEASES]: { tag_name: "v9.0.0" } });
    const ups = await findUpdates([stored({ repository: "acme/star" })], listed, f);
    expect(ups.get("acme.star")).toMatchObject({ version: "1.2.0", sha256: "a".repeat(64) });
    expect(f.calls).toEqual([]);
  });

  test("a listed id installed from somewhere else is not taken over by the list", async () => {
    const other = stored({ repository: "someone-else/star" });
    expect(listedFor(other, listed)).toBeNull();
    const f = fakeFetch({});
    expect((await findUpdates([other], listed, f)).size).toBe(0);
    expect(f.calls).toEqual([]); // nor asked of its own repo: it shares a listed id
  });

  test("an unlisted plugin with a repository is asked about; one without is not", async () => {
    const f = fakeFetch({ "https://api.github.com/repos/me/mine/releases/latest": { tag_name: "v2.0.0" } });
    const ups = await findUpdates(
      [stored({ id: "me.mine", repository: "me/mine" }), stored({ id: "me.local" })],
      listed,
      f,
    );
    expect([...ups.keys()]).toEqual(["me.mine"]);
    expect(ups.get("me.mine")?.sha256).toBeUndefined();
    expect(f.calls).toEqual(["https://api.github.com/repos/me/mine/releases/latest"]);
  });

  test("a repository that fails is no update, not an error", async () => {
    const f = (async () => {
      throw new TypeError("offline");
    }) as FetchLike;
    expect((await findUpdates([stored({ id: "me.mine", repository: "me/mine" })], [], f)).size).toBe(0);
  });
});

describe("downloadPluginFile", () => {
  test("returns the bytes when they hash to the pinned value", async () => {
    const f = fakeFetch({ "https://x/p.js": FLANGE });
    const bytes = await downloadPluginFile(f, { url: "https://x/p.js", sha256: sha(FLANGE) });
    expect(new TextDecoder().decode(bytes)).toBe(FLANGE);
  });

  test("refuses a file that is not the one on the list", async () => {
    const f = fakeFetch({ "https://x/p.js": `${FLANGE}\n// changed` });
    await expect(downloadPluginFile(f, { url: "https://x/p.js", sha256: sha(FLANGE) })).rejects.toThrow(/not the one on the plugin list/);
  });
});

describe("PluginUpdates", () => {
  // Node has no localStorage: a page's worth of it, emptied per test.
  const storage = new Map<string, string>();
  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const LIST = "http://localhost:3000/plugins/index.json";
  const at = () => LIST;

  test("checks at most once a day on start-up, and remembers what it found", async () => {
    let now = 1_000_000;
    const installed = [stored({ id: "me.mine", repository: "me/mine" })];
    const f = fakeFetch({ [LIST]: { plugins: [] }, "https://api.github.com/repos/me/mine/releases/latest": { tag_name: "v1.1.0" } });
    const u = new PluginUpdates(() => installed, f, () => now, at);
    expect((await u.checkIfDue()).map((x) => x.version)).toEqual(["1.1.0"]);
    const asked = f.calls.length;
    now += PLUGIN_CHECK_INTERVAL_MS - 1;
    expect((await u.checkIfDue()).map((x) => x.version)).toEqual(["1.1.0"]);
    expect(f.calls.length).toBe(asked);
    // A new page (a reload) shows what was found without asking again.
    const again = new PluginUpdates(() => installed, f, () => now, at);
    expect(again.for("me.mine")?.version).toBe("1.1.0");
    expect(f.calls.length).toBe(asked);
    now += 2;
    await u.checkIfDue();
    expect(f.calls.length).toBeGreaterThan(asked);
  });

  test("an update stops being offered once it is installed or the plugin removed", async () => {
    let installed = [stored({ id: "me.mine", repository: "me/mine" })];
    const f = fakeFetch({ [LIST]: { plugins: [] }, "https://api.github.com/repos/me/mine/releases/latest": { tag_name: "v1.1.0" } });
    const u = new PluginUpdates(() => installed, f, Date.now, at);
    await u.checkNow();
    expect(u.available()).toHaveLength(1);
    installed = [stored({ id: "me.mine", repository: "me/mine", version: "1.1.0" })];
    expect(u.available()).toHaveLength(0);
    installed = [];
    u.settle();
    expect(new PluginUpdates(() => [stored({ id: "me.mine" })], f, Date.now, at).for("me.mine")).toBeNull();
  });

  // Whether a plugin is listed decides where its file may come from; without
  // the list, asking its repository instead would be guessing.
  test("without the list nothing is checked, and what was found before stays", async () => {
    const installed = [stored({ id: "me.mine", repository: "me/mine" })];
    const good = fakeFetch({ [LIST]: { plugins: [] }, "https://api.github.com/repos/me/mine/releases/latest": { tag_name: "v1.1.0" } });
    await new PluginUpdates(() => installed, good, Date.now, at).checkNow();
    const down = fakeFetch({ [LIST]: 503 });
    const u = new PluginUpdates(() => installed, down, Date.now, at);
    await expect(u.checkNow()).rejects.toThrow(/could not be loaded/);
    expect(down.calls).toEqual([LIST]);
    expect(u.for("me.mine")?.version).toBe("1.1.0");
    expect(await u.checkIfDue()).toHaveLength(1); // the start-up check swallows it
  });
});

describe("installing what was offered", () => {
  const managers: PluginManager[] = [];
  afterEach(async () => {
    for (const m of managers.splice(0)) for (const p of m.list()) await m.uninstall(p.manifest.id);
  });
  const manager = () => {
    const sb = vmPluginSandbox();
    const m = new PluginManager(memoryPluginStore(), () => sb);
    managers.push(m);
    return m;
  };

  test("a download that is not the id and version offered is refused, and nothing changes", async () => {
    const m = manager();
    await m.install(pluginFile("1.0.0"));
    await expect(m.install(pluginFile("1.0.1"), { expect: { id: "test.p", version: "1.1.0" } })).rejects.toThrow(
      /not test\.p 1\.1\.0 as offered/,
    );
    expect(m.list()[0].manifest.version).toBe("1.0.0");
  });

  test("the README is kept with the plugin, and replaced with it", async () => {
    const m = manager();
    await m.install(pluginFile("1.0.0"), { readme: "first" });
    expect(m.list()[0].readme).toBe("first");
    await m.install(pluginFile("1.1.0"), { expect: { id: "test.p", version: "1.1.0" } });
    expect(m.list()[0].readme).toBeUndefined();
  });
});

describe("public/plugins/index.json, the list that ships", () => {
  const raw = JSON.parse(readFileSync("public/plugins/index.json", "utf8")) as { plugins: Record<string, unknown>[] };
  const list = parseCatalog(raw, BASE);

  test("every entry passes the app's own rules (a dropped entry would silently vanish)", () => {
    expect(list.map((e) => e.id)).toEqual(raw.plugins.map((e) => e.id));
  });

  // An official file edited without its entry would be refused by every user's
  // app as "not the one on the plugin list". This is where that is caught.
  test("each official file hashes to its entry, and is the plugin and version listed", async () => {
    const official = list.filter((e) => e.tier === "official");
    expect(official.length).toBeGreaterThan(0);
    const m = new PluginManager(memoryPluginStore(), () => vmPluginSandbox());
    for (const e of official) {
      const path = `public${new URL(e.url).pathname}`;
      const source = readFileSync(path, "utf8");
      expect(sha(readFileSync(path)), `${path}: update its sha256 in index.json`).toBe(e.sha256);
      const manifest = await m.inspect(source);
      expect({ id: manifest.id, version: manifest.version }, path).toEqual({ id: e.id, version: e.version });
      expect(manifest.name, path).toBe(e.name);
    }
  });
});
