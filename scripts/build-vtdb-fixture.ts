/**
 * Build test/fixtures/vectric-sample.vtdb: a Vectric tool database in the layout
 * real ones have (read off a bit maker's published file, which is NOT in this
 * repo), filled with tools made up here. The Vectric importer plugin
 * (public/plugins/vectric-tools.js) is tested against it, in unit tests and e2e.
 *
 *   npx tsx scripts/build-vtdb-fixture.ts
 *
 * Needs Node 22.5 or later (`node:sqlite`). It is built to exercise the plugin's
 * SQLite reader, not only its mapping: 1 KB pages, so the tables need interior
 * b-tree pages; notes long enough to spill onto overflow pages; and
 * `tool_number` added by ALTER TABLE after some rows exist, as Vectric's own
 * migrations did, so older rows are shorter than the table.
 */

import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const OUT = resolve("test/fixtures/vectric-sample.vtdb");
if (existsSync(OUT)) rmSync(OUT);
const db = new DatabaseSync(OUT);
db.exec("PRAGMA page_size = 1024; PRAGMA journal_mode = DELETE;");
db.exec(`
CREATE TABLE "tool_tree_entry" ("id" TEXT NOT NULL UNIQUE, "parent_group_id" TEXT, "sibling_order" INTEGER NOT NULL,
  "tool_geometry_id" TEXT UNIQUE, "name" TEXT, "notes" TEXT, "expanded" INTEGER, PRIMARY KEY("id","parent_group_id","sibling_order"));
CREATE TABLE "material" ("id" TEXT NOT NULL UNIQUE, "name" TEXT NOT NULL UNIQUE, PRIMARY KEY("id"));
CREATE TABLE "tool_cutting_data" ("id" TEXT NOT NULL UNIQUE, "rate_units" INTEGER NOT NULL, "feed_rate" REAL,
  "plunge_rate" REAL, "spindle_speed" INTEGER, "spindle_dir" INTEGER, "stepdown" REAL, "stepover" REAL, PRIMARY KEY("id"));
CREATE TABLE "tool_entity" ("id" TEXT NOT NULL UNIQUE, "material_id" TEXT, "machine_id" TEXT, "tool_geometry_id" TEXT,
  "tool_cutting_data_id" TEXT NOT NULL, PRIMARY KEY("tool_geometry_id","material_id","machine_id"));
CREATE TABLE "tool_geometry" ("id" TEXT NOT NULL UNIQUE, "name_format" TEXT NOT NULL, "notes" TEXT, "tool_type" INTEGER NOT NULL,
  "units" INTEGER NOT NULL, "diameter" REAL, "included_angle" REAL, "flat_diameter" REAL, "num_flutes" INTEGER,
  "flute_length" REAL, "outline" BLOB, "tip_radius" REAL, PRIMARY KEY("id"));
`);

const ins = (table: string, row: Record<string, unknown>) => {
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(
    ...(Object.values(row) as never[]),
  );
};

ins("material", { id: "mat-hard", name: "Hardwood" });
ins("material", { id: "mat-soft", name: "Softwood" });
ins("tool_tree_entry", { id: "grp-root", parent_group_id: null, sibling_order: 0, name: "Sample Bits Co" });
ins("tool_tree_entry", { id: "grp-flat", parent_group_id: "grp-root", sibling_order: 0, name: "Flat end mills" });
ins("tool_tree_entry", { id: "grp-carve", parent_group_id: "grp-root", sibling_order: 1, name: "Carving bits" });

const LONG_NOTE = `Sample note. ${"Chipload 0.05 mm/tooth in hardwood. ".repeat(80)}`; // ~3 kB: overflow pages
let order = 0;
let cd = 0;
function tool(
  id: string,
  group: string,
  g: Record<string, unknown>,
  cutting: { rate_units: number; feed: number; plunge: number; rpm: number; number?: number; material?: string }[],
): void {
  ins("tool_geometry", { id, notes: null, ...g });
  ins("tool_tree_entry", { id: `t-${id}`, parent_group_id: group, sibling_order: order++, tool_geometry_id: id });
  for (const c of cutting) {
    const cid = `cd-${cd++}`;
    ins("tool_cutting_data", {
      id: cid,
      rate_units: c.rate_units,
      feed_rate: c.feed,
      plunge_rate: c.plunge,
      spindle_speed: c.rpm,
      spindle_dir: 1,
      ...(c.number !== undefined ? { tool_number: c.number } : {}),
    });
    ins("tool_entity", { id: `e-${cid}`, material_id: c.material ?? null, tool_geometry_id: id, tool_cutting_data_id: cid });
  }
}

// Before tool_number existed: these rows have no tool_number column at all.
tool("em-6", "grp-flat", { name_format: "Sample 6 mm upcut", tool_type: 1, units: 0, diameter: 6, num_flutes: 2, notes: LONG_NOTE }, [
  { rate_units: 1, feed: 1800, plunge: 600, rpm: 18000, material: "mat-soft" },
  { rate_units: 1, feed: 1200, plunge: 400, rpm: 16000, material: "mat-hard" },
]);
db.exec(`ALTER TABLE "tool_cutting_data" ADD COLUMN "tool_number" INTEGER`);
tool("em-quarter", "grp-flat", { name_format: '1/4" downcut', tool_type: 1, units: 1, diameter: 0.25, num_flutes: 2 }, [
  { rate_units: 4, feed: 60, plunge: 20, rpm: 18000, number: 2 },
]);
tool(
  "bn-3",
  "grp-carve",
  { name_format: "{Tool Type} {Diameter} {Units Short}", tool_type: 2, units: 0, diameter: 3, num_flutes: 2 },
  [{ rate_units: 0, feed: 25, plunge: 10, rpm: 20000, number: 3 }], // mm/sec
);
tool("vb-60", "grp-carve", { name_format: "60° V-bit", tool_type: 4, units: 0, diameter: 12.7, included_angle: 60, flat_diameter: 0 }, [
  { rate_units: 1, feed: 2000, plunge: 500, rpm: 18000, number: 4 },
]);
tool(
  "tbn-1",
  "grp-carve",
  { name_format: "Tapered ball 0.5 mm tip", tool_type: 5, units: 0, diameter: 3.175, included_angle: 7.2, tip_radius: 0.25, num_flutes: 2 },
  [{ rate_units: 1, feed: 1500, plunge: 400, rpm: 20000, number: 5 }],
);
// A Vectric type RapidCAM has no tool for: the plugin returns it, RapidCAM skips it.
tool("drill-5", "grp-flat", { name_format: "5 mm drill", tool_type: 6, units: 0, diameter: 5 }, [
  { rate_units: 1, feed: 300, plunge: 300, rpm: 6000, number: 6 },
]);
// Enough plain tools that the tables need more than one level of b-tree pages.
for (let i = 0; i < 60; i++) {
  tool(`em-bulk-${i}`, "grp-flat", { name_format: `Bulk end mill ${i + 1}`, tool_type: 1, units: 0, diameter: 1 + i / 10, num_flutes: 2 }, [
    { rate_units: 1, feed: 900 + i, plunge: 300, rpm: 18000, number: 10 + i },
  ]);
}
db.close();
console.log(`wrote ${OUT}`);
