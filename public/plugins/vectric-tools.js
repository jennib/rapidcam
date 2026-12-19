// Vectric tool database importer: a RapidCAM tool library import plugin (plugin API 3).
//
// Reads the .vtdb files VCarve, Aspire and Cut2D (version 10 and later) keep their
// tools in, and the Vectric downloads bit makers publish. A .vtdb is a SQLite
// database; this file carries its own small read-only SQLite reader, because a
// plugin gets no libraries, no WebAssembly and no network. It returns plain tool
// records, and RapidCAM checks every one before you see the import preview.
//
// Read from a real vendor file (Verkstaden5's, 2026-11). What that file showed:
//   tool_geometry      one row per tool: name_format, tool_type, units, diameter,
//                      included_angle, flat_diameter, tip_radius, num_flutes
//   tool_cutting_data  feeds and speeds: rate_units, feed_rate, plunge_rate,
//                      spindle_speed, tool_number
//   tool_entity        joins them, one row per tool and material
//   material           material names; tool_tree_entry the folders tools sit in
//   tool_type 1 end mill, 2 ball nose, 4 V-bit, 5 tapered ball nose; units 0 mm;
//   rate_units 1 mm/min.
// NOT yet seen in a real file, and so taken from the order of Vectric's own unit
// lists: units 1 inch; rate_units 0 mm/s, 2 m/min, 3 in/s, 4 in/min, 5 ft/min.
// Other tool types (drills, form tools, engraving, thread mills, laser) are
// returned with their Vectric type number, and RapidCAM lists them as skipped.
// A tool with several materials gets one material's feeds, and the preview names it.

definePlugin({
  id: "rapidcam.vectric-tools",
  name: "Vectric tool database",
  version: "1.0.0",
  api: 3,
  author: "RapidCAM",
  description: "Imports VCarve, Aspire and Cut2D tool databases (.vtdb), and bit makers' Vectric downloads, into the Tool Library.",
  toolImporters: [
    {
      id: "vtdb",
      name: "Vectric tool database",
      description: "VCarve, Aspire and Cut2D .vtdb files, and bit makers' Vectric downloads",
      extensions: ["vtdb"],
      read(bytes) {
        return readVtdb(openSqlite(bytes));
      },
    },
  ],
});

// ---------------------------------------------------------------- SQLite, read only

function openSqlite(b) {
  const MAGIC = "SQLite format 3\u0000";
  for (let i = 0; i < 16; i++) {
    if (b[i] !== MAGIC.charCodeAt(i)) throw new Error("this is not a Vectric tool database (not a SQLite file)");
  }
  const u16 = (o) => (b[o] << 8) | b[o + 1];
  const u32 = (o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  let pageSize = u16(16);
  if (pageSize === 1) pageSize = 65536;
  if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) throw new Error("the database's page size is not valid");
  const usable = pageSize - b[20];
  if (b[56] !== 0 && u32(56) !== 1) throw new Error("the database is not UTF-8 text");
  const pageCount = Math.floor(b.length / pageSize);
  const utf8 = new TextDecoder("utf-8");

  // A SQLite varint in `buf` at `o`: [value, offset after it].
  function varint(o, buf = b) {
    let v = 0;
    for (let i = 0; i < 8; i++) {
      const c = buf[o + i];
      v = v * 128 + (c & 0x7f);
      if (c < 0x80) return [v, o + i + 1];
    }
    return [v * 256 + buf[o + 8], o + 9];
  }

  function pageStart(n) {
    if (n < 1 || n > pageCount) throw new Error(`the database points at page ${n}, which it does not have`);
    return (n - 1) * pageSize;
  }

  // The payload of one table-leaf cell, following overflow pages if it spilled.
  function payload(o) {
    let p;
    [p, o] = varint(o);
    let rowid;
    [rowid, o] = varint(o);
    const x = usable - 35;
    let local = p;
    if (p > x) {
      const m = Math.floor(((usable - 12) * 32) / 255) - 23;
      const k = m + ((p - m) % (usable - 4));
      local = k <= x ? k : m;
    }
    if (local === p) return { rowid, data: b.subarray(o, o + p) };
    const out = new Uint8Array(p);
    out.set(b.subarray(o, o + local), 0);
    let have = local;
    let next = u32(o + local);
    const seen = new Set();
    while (have < p) {
      if (next === 0 || seen.has(next)) throw new Error("a record's overflow chain is broken");
      seen.add(next);
      const s = pageStart(next);
      const n = Math.min(usable - 4, p - have);
      out.set(b.subarray(s + 4, s + 4 + n), have);
      have += n;
      next = u32(s);
    }
    return { rowid, data: out };
  }

  function record(data) {
    let [hlen, o] = varint(0, data);
    const types = [];
    while (o < hlen) {
      let t;
      [t, o] = varint(o, data);
      types.push(t);
    }
    let p = hlen;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    // A signed big-endian integer of n bytes.
    const int = (n) => {
      let u = 0;
      for (let i = 0; i < n; i++) u = u * 256 + data[p + i];
      if (data[p] & 0x80) u -= 2 ** (8 * n);
      p += n;
      return u;
    };
    return types.map((t) => {
      if (t === 0) return null;
      if (t >= 1 && t <= 4) return int(t);
      if (t === 5) return int(6);
      if (t === 6) return int(8);
      if (t === 7) {
        const f = dv.getFloat64(p);
        p += 8;
        return f;
      }
      if (t === 8) return 0;
      if (t === 9) return 1;
      if (t >= 12) {
        const n = (t - (t % 2 === 0 ? 12 : 13)) / 2;
        const s = data.subarray(p, p + n);
        p += n;
        return t % 2 === 0 ? s : utf8.decode(s);
      }
      throw new Error("the database has a record it cannot read");
    });
  }

  // Every row of the table whose b-tree starts at `root`, as [rowid, values].
  function rows(root) {
    const out = [];
    const stack = [root];
    const seen = new Set();
    while (stack.length) {
      const n = stack.pop();
      if (seen.has(n)) throw new Error("the database's tables loop back on themselves");
      seen.add(n);
      const s = pageStart(n);
      const h = n === 1 ? s + 100 : s;
      const kind = b[h];
      const cells = u16(h + 3);
      if (kind === 13) {
        for (let i = 0; i < cells; i++) {
          const c = payload(s + u16(h + 8 + i * 2));
          out.push([c.rowid, record(c.data)]);
        }
      } else if (kind === 5) {
        stack.push(u32(h + 8));
        for (let i = cells - 1; i >= 0; i--) stack.push(u32(s + u16(h + 12 + i * 2)));
      } else {
        throw new Error(`the database has a page of a kind (${kind}) a table does not use`);
      }
    }
    return out.sort((a, c) => a[0] - c[0]);
  }

  // Column names, in order, from a CREATE TABLE statement.
  function columns(sql) {
    const body = sql.slice(sql.indexOf("(") + 1, sql.lastIndexOf(")"));
    const defs = [];
    let depth = 0;
    let quote = "";
    let cur = "";
    for (const ch of body) {
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "[") quote = "]";
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) {
        defs.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    defs.push(cur);
    const cols = [];
    for (const d0 of defs) {
      const d = d0.trim();
      if (/^(constraint|primary|foreign|unique|check)\b/i.test(d)) continue;
      const m = /^(?:"((?:[^"]|"")*)"|`([^`]*)`|\[([^\]]*)\]|([^\s(]+))/.exec(d);
      if (!m) continue;
      const name = (m[1] !== undefined ? m[1].replace(/""/g, '"') : (m[2] ?? m[3] ?? m[4])).toLowerCase();
      cols.push({ name, rowid: /^\S+\s+integer\s+primary\s+key\b/i.test(d.replace(/^"[^"]*"/, "x")) });
    }
    return cols;
  }

  const tables = new Map();
  for (const [, r] of rows(1)) {
    if (r[0] === "table" && typeof r[4] === "string") tables.set(String(r[1]).toLowerCase(), { root: r[3], sql: r[4] });
  }

  return {
    has: (name) => tables.has(name),
    /** Every row of `name` as an object keyed by column name. */
    table(name) {
      const t = tables.get(name);
      if (!t) throw new Error(`this is not a Vectric tool database (it has no ${name} table)`);
      const cols = columns(t.sql);
      return rows(t.root).map(([rowid, vals]) => {
        const o = { rowid };
        // Columns added later by ALTER TABLE are missing from older rows: null.
        cols.forEach((c, i) => {
          o[c.name] = c.rowid && vals[i] == null ? rowid : (vals[i] ?? null);
        });
        return o;
      });
    },
  };
}

// ---------------------------------------------------------------- Vectric tools

const TYPES = { 1: "end-mill", 2: "ball-nose", 4: "v-bit", 5: "tapered-ball-nose" };
// mm per minute, per one unit of each `rate_units` code.
const RATE_MM_PER_MIN = { 0: 60, 1: 1, 2: 1000, 3: 25.4 * 60, 4: 25.4, 5: 304.8 };

function readVtdb(db) {
  const geometry = db.table("tool_geometry");
  const entity = db.table("tool_entity");
  const cutting = new Map(db.table("tool_cutting_data").map((c) => [c.id, c]));
  const materials = db.has("material") ? db.table("material") : [];
  const materialName = new Map(materials.map((m) => [m.id, m.name]));
  const materialOrder = new Map(materials.map((m, i) => [m.id, i]));
  const tree = db.has("tool_tree_entry") ? db.table("tool_tree_entry") : [];
  const treeById = new Map(tree.map((e) => [e.id, e]));
  const entryOfTool = new Map(tree.filter((e) => e.tool_geometry_id).map((e) => [e.tool_geometry_id, e]));
  const byTool = new Map();
  for (const e of entity) {
    if (!byTool.has(e.tool_geometry_id)) byTool.set(e.tool_geometry_id, []);
    byTool.get(e.tool_geometry_id).push(e);
  }

  // The folders a tool sits in, outermost first.
  const folders = (toolId) => {
    const out = [];
    let e = entryOfTool.get(toolId);
    const seen = new Set();
    while (e && e.parent_group_id && !seen.has(e.parent_group_id)) {
      seen.add(e.parent_group_id);
      e = treeById.get(e.parent_group_id);
      if (e && e.name) out.unshift(String(e.name));
    }
    return out;
  };

  // In the order Vectric's tree shows them (each folder's entries by sibling_order,
  // depth first), then any tool not in the tree.
  const kids = new Map();
  for (const e of tree) {
    const k = e.parent_group_id ?? "";
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(e);
  }
  const order = new Map();
  const walked = new Set();
  const walk = (parent) => {
    if (walked.has(parent)) return;
    walked.add(parent);
    for (const e of (kids.get(parent) ?? []).sort((a, c) => a.sibling_order - c.sibling_order)) {
      if (e.tool_geometry_id) order.set(e.tool_geometry_id, order.size);
      walk(e.id);
    }
  };
  walk("");
  geometry.sort((a, c) => (order.get(a.id) ?? 1e9 + a.rowid) - (order.get(c.id) ?? 1e9 + c.rowid));

  return geometry.map((g) => {
    const inch = g.units === 1;
    const unit = inch ? "in" : "mm";
    const type = TYPES[g.tool_type] ?? `Vectric tool type ${g.tool_type}`;
    const r = { name: expandName(g, unit), type, unit, diameter: g.diameter };
    if (g.num_flutes > 0) r.flutes = g.num_flutes;
    if (type === "v-bit") {
      r.vAngle = g.included_angle;
      r.tipDiameter = g.flat_diameter ?? 0;
    } else if (type === "tapered-ball-nose") {
      r.vAngle = g.included_angle;
      r.tipDiameter = g.tip_radius != null ? g.tip_radius * 2 : undefined;
    }
    // Which cutting data: the one for no particular material, else the first material.
    const rows = (byTool.get(g.id) ?? [])
      .map((e) => ({ e, c: cutting.get(e.tool_cutting_data_id) }))
      .filter((x) => x.c);
    rows.sort((a, c) => rank(a.e) - rank(c.e));
    function rank(e) {
      return e.material_id == null ? -1 : (materialOrder.get(e.material_id) ?? 1e9);
    }
    const notes = [];
    const path = folders(g.id);
    if (path.length) r.vendor = path[0];
    if (path.length > 1) notes.push(path[path.length - 1]);
    const pick = rows[0];
    if (pick) {
      const c = pick.c;
      const k = RATE_MM_PER_MIN[c.rate_units];
      if (k !== undefined) {
        const per = (v) => (v > 0 ? (v * k) / (inch ? 25.4 : 1) : undefined);
        r.feedrate = per(c.feed_rate);
        r.plungeRate = per(c.plunge_rate);
      } else {
        notes.push(`feeds in unknown unit ${c.rate_units}`);
      }
      if (c.spindle_speed > 0) r.spindleSpeed = c.spindle_speed;
      if (c.tool_number > 0) r.number = c.tool_number;
      const mat = pick.e.material_id != null ? materialName.get(pick.e.material_id) : null;
      if (mat) notes.push(rows.length > 1 ? `feeds for ${mat} (1 of ${rows.length} materials)` : `feeds for ${mat}`);
    }
    if (notes.length) r.note = notes.join(" · ").slice(0, 120);
    return r;
  });
}

// Vectric names may hold fields such as {Diameter}; fill in the ones it documents.
function expandName(g, unit) {
  const fmt = String(g.name_format ?? "").trim();
  if (!fmt.includes("{")) return fmt.slice(0, 120) || `Tool ${g.rowid}`;
  const n = (v) => (v == null ? "" : String(Math.round(v * 10000) / 10000));
  const fields = {
    "tool type": TYPES[g.tool_type] ?? "Tool",
    "units short": unit,
    diameter: n(g.diameter),
    "included angle": n(g.included_angle),
    "side angle": g.included_angle == null ? "" : n(g.included_angle / 2),
    "tip radius": n(g.tip_radius),
    "num flutes": n(g.num_flutes),
  };
  return fmt
    .replace(/\{([^}|]+)(\|[^}]*)?\}/g, (m, k) => fields[k.trim().toLowerCase()] ?? m)
    .slice(0, 120);
}
