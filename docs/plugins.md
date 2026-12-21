# Writing a RapidCAM plugin

A plugin adds **parts to the Insert menu**: a shape you set up with a few
numbers, like the built-in Finger-Joint Box and Spur Gear. It places them in the
design, can suggest toolpaths for them, and stays editable: select the part,
click **Edit…**, change a number and it is rebuilt where it sits.

Plugin API 2 adds a second kind: a **post-processor**, which adds a machine
controller to **Machine Settings** next to GRBL, LinuxCNC and Smoothieware
([see below](#post-processors)). Plugin API 3 adds a third: a **tool library
importer**, which reads another CAM app's tool library file into the **Tool
Library** ([see below](#tool-library-importers)). Plugin API 4 adds a fourth:
a **selection command**, which reads the shapes the user has selected and
changes them, in one undo step ([see below](#selection-commands)). A plugin may
add any mix of the four. It cannot change the app, or any shape the user did
not select.

- Install: **Plugins → Install from file…**, then pick the `.js` file
  or a `.zip` package ([see below](#sharing-a-plugin)). Plugins on RapidCAM's
  list install from **Plugins → Browse plugins…**. The **Plugins** menu lists
  every installed plugin with the parts, controllers, importers and commands it adds; **Manage
  plugins…** opens the dialog to update or remove them.
- Worked examples: [`example-flange.js`](https://rapidcam.app/plugins/example-flange.js),
  a round flange with a ring of bolt holes, and
  [`mach3-post.js`](https://rapidcam.app/plugins/mach3-post.js), a post for
  Mach3 and UCCNC, and
  [`vectric-tools.js`](https://rapidcam.app/plugins/vectric-tools.js), an
  importer for Vectric tool databases, and
  [`shape-tools.js`](https://rapidcam.app/plugins/shape-tools.js), two selection
  commands. Read them next to this guide.
- Check one without the app: `npm run cli -- plugin-check my-plugin.js` in a
  checkout of RapidCAM, or the `check_plugin` tool of its MCP server
  ([see below](#checking-a-plugin-without-the-app)).

## The file

A plugin is **one plain JavaScript file** that calls `definePlugin` once. No
`import`, no `export`, no build step, no dependencies.

```js
definePlugin({
  id: "yourname.shelf-pins",        // unique; lowercase letters, digits, . _ -
  name: "Shelf pin holes",          // shown in the Plugins dialog
  version: "1.0.0",
  author: "Your Name",              // optional
  description: "Rows of shelf-pin holes for a cabinet side",  // optional
  repository: "yourname/shelf-pins", // optional; your GitHub repo, for updates
  api: 1,                           // optional; the plugin API this file was written for
  generators: [
    {
      id: "pin-rows",               // unique within this plugin
      name: "Shelf pin rows",       // the Insert menu item
      description: "Two rows of 5 mm holes at a 32 mm pitch",
      placement: "centre",          // optional, see "Placement"
      build(s) {
        const rows = s.param("count", 10, { min: 1, max: 60, int: true, label: "Holes per row" });
        const holes = [];
        for (let i = 0; i < rows; i++) {
          s.key(`left-${i}`);
          holes.push(s.circle({ x: -100, y: i * 32 }, 2.5));
          s.key(`right-${i}`);
          holes.push(s.circle({ x: 100, y: i * 32 }, 2.5));
        }
        s.suggestOp({ name: "Shelf pins", kind: "drill", targets: holes, depth: -12, toolDiameter: 5 });
        return holes;
      },
    },
  ],
});
```

A part made by a plugin is saved in the `.rcam` file with the generator id
`plugin:<plugin id>/<generator id>`, here `plugin:yourname.shelf-pins/pin-rows`.
**Never change an id once people use your plugin**: their saved parts name it.
Change `version` instead.

## `build(s)`

`build` is called with a sketch, `s`, every time the part is drawn: when the
dialog opens, on every keystroke in it, and whenever the part is edited later.
Draw with `s`, and **return the shapes that make up the part**.

All lengths are **millimetres** and all angles **degrees**, whatever unit the
user works in. Points are `{ x, y }`, with y up.

`build` must give the same drawing for the same numbers, every time. Don't use
`Math.random()` or the date: the part would change each time it is redrawn.

### Drawing

Each call draws one shape and returns a handle to it.

| Call | Draws |
|---|---|
| `s.line(a, b)` | a line from point `a` to point `b` |
| `s.circle(centre, radius)` | a circle |
| `s.rect(corner, { w, h })` | a rectangle from its lower-left corner |
| `s.polyline(points, { closed })` | connected straight segments; `closed: true` joins the last point to the first |
| `s.polygon({ sides, center, radius, rotationDeg })` | a regular polygon (3–1000 sides), editable as a polygon afterwards |
| `s.arc(centre, radius, startDeg, endDeg)` | an arc, counter-clockwise from start to end |
| `s.bezier(p0, p1, p2, p3)` | a cubic Bézier curve |
| `s.point(p)` | a point |

Text is not available to plugins yet (`s.textToPath` tells you so if you call it).

### Parameters

```js
const w = s.param("width", 300, { min: 50, max: 2000, unit: "len", label: "Width" });
```

`s.param(name, default, options)` declares a field in the part's dialog and
returns its current value. Declare every parameter on every run, in the same
order, before you use it.

| Option | Meaning |
|---|---|
| `min`, `max` | the allowed range; values outside it are clamped |
| `int: true` | whole numbers only |
| `step` | how far the arrow keys move it |
| `unit: "len"` | a length: the dialog shows and takes it in the user's unit, and your code still gets millimetres |
| `label` | the field's label (default: the name) |
| `choices: [{ value, label }, …]` | a drop-down instead of a number field |

The name is letters, digits and `_`, starting with a letter. A user can also
type a formula into the field, such as `stock_width - 20`; you still receive a
number.

Two names are filled in from the project when the part is inserted. A length
named `thickness` starts as the formula `stock`, the board thickness in Project
Settings. A length named `jointClearance` starts as `fit`, the project's Joint
clearance: how much wider a slot is than the part that goes into it, in total,
not per side. Change the board or the clearance and the part is rebuilt to
match. On a laser `jointClearance` keeps your default, because the beam's kerf
already loosens a joint.

### Keys: keeping toolpaths attached through an edit

```js
s.key("outline");
const outline = s.circle(centre, r);
```

`s.key(name)` names the **next** shape drawn. When the part is rebuilt after an
edit, a shape with the same key keeps its identity, so the toolpaths,
dimensions and constraints the user attached to it stay attached. Without keys
the shapes are matched by drawing order, which breaks as soon as an edit adds
or removes one. Key everything someone might cut, and make each key unique
within one run.

### Notes

`s.note(text)` shows a line under the dialog's fields, for the problems a
number can cause: "The bolt holes run off the edge". `s.len(mm)` formats a
length in the user's unit for a note: `s.len(25.4)` is `"25.40 mm"` in a
millimetre design and `"1.000 in"` in an inch one.

### Layers

`s.layer("Pockets", "#f59e0b")` puts the shapes drawn after it on that layer,
creating it if needed; `s.layer()` goes back to the user's current layer. The
colour is `#rgb` or `#rrggbb`. `s.layer("Clamps", "#888888", { fixture: true, fixtureHeight: 20 })`
makes it a workholding layer: its closed shapes are clamps, not shapes to cut,
standing `fixtureHeight` mm above the top of the stock, and pre-flight warns when
a toolpath runs into one.

### Variables

`s.variable("shelfDepth", "300")` adds a document variable when the part is
inserted, so other dimensions can use it.

### Suggested toolpaths

```js
s.suggestOp({ name: "Outline", kind: "profile-outside", targets: [outline], depth: "through" });
```

Toolpaths created with the part when the user leaves **Create toolpaths**
ticked. `targets` are handles this run drew.

Each toolpath runs a tool from the user's tool library: the one of the right
type closest to `toolDiameter` and no wider than `maxToolDiameter`, or for
`drill` a drill bit of exactly the hole's size. A tool in the unit the user
draws in comes first, so `toolDiameter: 6` gets a 1/4" end mill in an inch job
and a 6 mm one in a metric job; a tool in the other unit is used only when none
in theirs fits. It takes that tool's feeds
and its T-number, unless another cutter in the user's job already holds that
number, and then one nothing else uses. A `stepdown` you give still wins over the tool's.
If the library has nothing that fits, the toolpath uses a cutter of
`toolDiameter`, numbered so it doesn't clash with any library tool, and the
Insert dialog tells the user which toolpath that is.

| Field | |
|---|---|
| `kind` | `"profile-outside"`, `"profile-inside"`, `"pocket"`, `"engrave"` or `"drill"` |
| `depth` | millimetres, negative (`-6` is 6 mm deep), or `"through"` for the stock's full thickness |
| `toolDiameter` | optional; the cutter size in mm, or the hole size for `drill` |
| `maxToolDiameter` | optional; the widest cutter the cut can take at all, in mm (a slot's width). Defaults to `toolDiameter` |
| `stepdown` | optional; mm per pass |
| `cornerStyle` | optional; `"dogbone"` or `"tbone"` relief in inside corners |
| `tabs: false` | optional; no hold-down tabs on a through outside profile |

### What `s` tells you

- `s.stock`: the blank, in mm: `{ x, y, width, height, thickness }`.
- `s.displayUnit`: `"mm"` or `"in"`, the unit the user works in.

## Post-processors

A post (plugin API 2) adds a controller to **Machine Settings** and the
first-export question, listed after the built-in ones as "*name* (plugin)".
Pick it, and every mill program is written for it.

A post **does not write the program**. RapidCAM writes its GRBL program as
always (the preview, the backplot and the pre-flight read that one), then reads
it back and prints it again in your dialect: your number format, comment style
and line numbers, and your own lines for the setup, tool change, spindle,
coolant, pause and program end. Then it **checks the result against the GRBL
program, move by move**, before the file can be saved or sent
([see below](#the-post-check)).

```js
definePlugin({
  id: "yourname.mach3",
  name: "Mach3 post",
  version: "1.0.0",
  api: 2,                            // required for posts
  posts: [{
    id: "mach3",                     // unique within this plugin; never change it
    name: "Mach3 / UCCNC",           // the controller, as Machine Settings lists it
    description: "Parenthesis comments, T M6 tool changes, .tap files",
    extension: "tap",                // nc (default), tap, ngc, cnc, gcode or txt
    decimals: 4,                     // 3 (default) to 5
    trailingZeros: false,            // X1.5000 rather than X1.5
    leadingZero: true,               // X0.5 rather than X.5
    wordSpacing: true,               // G1 X1 rather than G1X1
    comments: "parentheses",         // "semicolon" (default), "parentheses" or "none"
    lineNumbers: { start: 10, step: 10 },  // or leave out for none
    modalMotion: false,              // true leaves out a G0/G1 that repeats the last one
    toolChanger: true,               // false: the controller ignores M6, so every change is manual
    blocks: {
      programStart: ["G90 G94 G91.1 G40 G49 G17", "G21"],
      toolChange: ["T[T] M6"],
      spindleOn: ["M3 S[S]"],
      programEnd: ["M30"],
    },
  }],
});
```

Machine Settings stores the choice as `plugin:<plugin id>/<post id>`, here
`plugin:yourname.mach3/mach3`. It is machine configuration: a design never
carries it, so sharing a design never shares your controller.

### Blocks

Each block is a list of lines that replaces GRBL's line for that event. A block
you leave out keeps GRBL's.

| Block | Replaces | Placeholders |
|---|---|---|
| `prologue` | nothing: lines before the program, like `%` | |
| `programStart` | `G21` `G90` `G17` | |
| `toolChange` | `T2 M6` (only when Machine Settings has a tool changer) | `[T]` |
| `pause` | the `M0` at a manual tool change | `[T]` |
| `spindleOn` | `M3 S18000` | `[S]` |
| `spindleSpeed` | `S12000`, a speed change while it runs | `[S]` |
| `spindleStop` | `M5`; must still contain `M5` | |
| `coolantMist`, `coolantFlood`, `coolantOff` | `M7`, `M8`, `M9` | |
| `programEnd` | `M30`; must contain `M30` or `M2` | |
| `epilogue` | nothing: lines after the program, like `%` | |

A block's lines may only use these words: `G4 P` (a dwell), `G17 G21 G40 G49
G54 G80 G90 G91.1 G94`, `M0 M1 M2 M3 M5 M6 M7 M8 M9 M30`, `T`, `S` and
comments. **Nothing that moves the machine** (G0–G3, G28, G30, G53, an axis
word), **shifts where it thinks it is** (G43, G92, a work offset other than G54)
or **changes what the numbers mean** (G20, G91, G90.1, G93). `G91.1` is allowed
because it sets what RapidCAM's arcs already mean: I and J measured from the
arc's start. A file that breaks this is refused at install, naming the block and
the word. Your custom start and end lines in Machine Settings are yours, and
pass through as you wrote them.

### Hooks

When a block is not enough, a post may bring functions. Each is handed one
event and prints it:

```js
hooks: {
  rapid(e, out) { return `G0 X${out.num(e.x ?? 0)} Y${out.num(e.y ?? 0)}`; },
  toolChange(e, out) { return [`T${e.t} M6`, out.comment(`tool ${e.t}`)]; },
  comment(e, out) { return out.comment(e.text.toUpperCase()); },
},
```

| Hook | Event |
|---|---|
| `rapid`, `feed`, `arc` | a move: `x` `y` `z` (only the words the move has), `f`; an arc also `i` `j` and `cw` |
| `dwell` | `p`, seconds |
| `programStart`, `pause`, `spindleStop`, `programEnd` | (`pause` has `t`, the next tool) |
| `toolChange` | `t` |
| `spindleOn`, `spindleSpeed` | `s` |
| `coolant` | `mode`: `"mist"`, `"flood"` or `"off"` |
| `comment` | `text` |

Return a line, a list of lines, or nothing for the default. `out.num(v)` prints
a number in your format, `out.comment(text)` a comment in your style (or `""`
when you write none), and `out.default()` the lines the post would print without
the hook. The event is read-only. RapidCAM adds the line numbers after the hooks
have run, so a hook never prints them. A hook may print at most 50 lines of up
to 256 characters for one event.

Hooks run in the same sandbox as parts ([below](#where-a-plugin-runs)), once per
program, over the whole program. The time limit grows with the program: 4
seconds plus one for every 20,000 events, at most a minute. A post without hooks
never starts the sandbox at all.

**A hook writes coordinates, and could write wrong ones.** That is what the post
check is for.

### The post check

Every program a post writes is held to the GRBL program for the same job, by the
same reader the pre-flight uses. It is an error when:

- a move was dropped, added or reordered, or changed from rapid to feed or from
  one arc direction to the other;
- a coordinate or an arc centre differs (a post may print more digits, never
  different ones);
- the feed, the spindle (on, off, speed), the coolant or the tool differs at any
  move;
- the spindle is still on when the program ends, the program never ends (`M30`
  or `M2`), or a command follows the end;
- a character is not plain ASCII;
- a word appears that the GRBL program does not use and a block may not use;
- the 3D preview's reader draws the program differently from the GRBL one.

These are shown with the rest of the pre-flight, naming the first line that
differs. Like every pre-flight error, you can still export with **Export
anyway**, so read them before you do.

The check also runs when the plugin is installed: each post writes RapidCAM's
test jobs (two tools, a manual change and a tool changer, arcs, coolant, custom
start and end lines), and a post that fails on one is not installed.

Two things a post cannot do. **Rotary jobs** are refused while a post plugin is
the controller (it writes flat mill programs only), and so is stitch tiling;
pick a built-in controller for those. **A laser or tufting machine** never uses
a post plugin.

## Tool library importers

An importer (plugin API 3) reads a tool library file another CAM app writes,
such as a Vectric `.vtdb` or a bit maker's download, into the **Tool Library**.
The user picks the file under **Import…** in the Tool Library (or drops it
there, or uses the importer's item in the **Plugins** menu). RapidCAM reads the
file and hands your `read` a **copy of its bytes**. You return plain tool
records. RapidCAM checks each one and shows the import preview, and the user
picks what to add.

```js
definePlugin({
  id: "yourname.acme-tools",
  name: "Acme tool library",
  version: "1.0.0",
  api: 3,                              // required for toolImporters
  toolImporters: [{
    id: "acme",                        // unique within this plugin
    name: "Acme tool library",         // what the file is, as the Plugins menu lists it
    description: "Acme CAM .atl files",
    extensions: ["atl"],               // what it reads; not tools, json or rcam
    read(bytes, file) {                // bytes: Uint8Array; file: { name, size }
      const text = new TextDecoder().decode(bytes);
      return text.split("\n").filter(Boolean).map((line) => {
        const [name, dia, feed] = line.split(",");
        return { name, type: "end-mill", unit: "mm", diameter: Number(dia), feedrate: Number(feed) };
      });
    },
  }],
});
```

`read` runs in the same sandbox as every plugin: no files, no network, no
storage, and it never sees the Tool Library. It must return the list
synchronously (no promises) within **10 seconds**. A file larger than **20 MB**
never reaches it. A plugin gets no libraries and no WebAssembly, so a binary
format needs its reader in the file. `vectric-tools.js` carries a small
read-only SQLite reader, for example.

### A tool record

| Field | | |
|---|---|---|
| `name` | required | text, at most 120 characters |
| `type` | required | `"end-mill"`, `"ball-nose"`, `"v-bit"`, `"tapered-ball-nose"` or `"drill"` |
| `unit` | required | `"mm"` or `"in"`: every length and feed below is in it |
| `diameter` | required | 0.05 to 200 mm |
| `vAngle` | V-bit, tapered | the included angle, 1 to 179° |
| `tipDiameter` | tapered (required), V-bit | 0 to the diameter |
| `tipAngle` | drill | 60 to 180° (118 if left out) |
| `feedrate`, `plungeRate` | | per minute, in `unit`: 1 to 50,000 mm/min |
| `spindleSpeed` | | 0 to 100,000 rpm |
| `number` | | the T-number in the file, a whole number 1 to 9999 |
| `flutes` | | a whole number 1 to 20 |
| `vendor`, `productId`, `note` | | text, at most 120 characters; `note` is shown in the preview's Details |

**RapidCAM converts to millimetres, not you.** Give the numbers as the file has
them and say which unit. A feed or speed you leave out gets RapidCAM's default,
and the preview says so. Any other field is ignored: an import cannot set a
tool's id, its safe Z or anything else.

### What RapidCAM checks

- A record that breaks a rule is **skipped**. The preview lists it with its row
  and the reason ("Row 12 (1/4 in downcut): diameter 0 mm is outside 0.05 to
  200 mm"). The rest still import.
- The whole file is refused, with your message or RapidCAM's, when `read`
  throws, takes too long, returns something that is not a list, returns more
  than 5,000 records, or returns none that pass.
- Every imported tool gets a **new id**. An import never replaces or edits a
  tool already in the library.
- A tool the library already has (same type, same name, diameter within
  0.001 mm) is shown "already in your library" and starts unticked.
- A T-number another tool already has is not kept: the tool gets the next free
  number, so an import never makes two tools share one.

An importer cannot be tested at install, because it needs a file. Check it with
`plugin-check --tools` ([see below](#checking-a-plugin-without-the-app)).

## Selection commands

A command (plugin API 4) works on the shapes the user has **selected**: it
reads them and changes them, like an Inkscape extension or a Fusion add-in
command. The user selects shapes and runs it from the **Plugins** menu, or from
**right-click → Plugins** on the selection. RapidCAM gives your `run` a copy of
the selected shapes it works on. You answer with edits. RapidCAM checks them
and applies them all as **one undo step**, or none of them.

```js
definePlugin({
  id: "yourname.nudge",
  name: "Nudge",
  version: "1.0.0",
  api: 4,                                // required for commands
  commands: [{
    id: "nudge-right",                   // unique within this plugin
    name: "Nudge right",                 // as the Plugins menu lists it
    description: "Moves the selected lines to the right",
    accepts: ["line"],                   // the shape types it reads; all of them if left out
    params: [{ name: "by", label: "Distance", default: 5, min: 0, unit: "len" }],
    run(sel, out, p) {
      for (const s of sel.shapes) {
        if (s.readOnly) continue;
        out.edit(s.ref, { a: { x: s.a.x + p.by, y: s.a.y }, b: { x: s.b.x + p.by, y: s.b.y } });
      }
    },
  }],
});
```

The menu item is greyed out until the selection has a shape the command
`accepts`. A command with `params` opens a small dialog first, which remembers
the last values. Each param takes `name`, `label` and `default`, and may have
`min`, `max`, `int: true` and `unit: "len"` (a length in mm, shown in the
user's unit).

### What a command is given

`sel.shapes` holds the selected shapes the command accepts, as plain data in
millimetres, with angles in degrees:

| `type` | Fields |
|---|---|
| `line` | `a`, `b` |
| `arc` | `center`, `radius`, `startAngle`, `endAngle` (counter-clockwise from start to end) |
| `circle` | `center`, `radius` |
| `ellipse` | `center`, `rx`, `ry`, `angle` |
| `rectangle` | `p0` (lower left), `p1` (upper right), `cornerRadii` (read only) |
| `polyline` | `points`, `closed` |
| `bezier` | `p0`, `p1`, `p2`, `p3` |
| `polybezier` | `nodes` (`pos`, `inH`, `outH`, `smooth`), `closed` |
| `point` | `at` |
| `text` | `text`, `font`, `size`, `position`, `angle`, `align`, `lineSpacing` |

Every shape also has `ref` (this run's name for it: `"s0"`, `"s1"`…),
`construction`, and `readOnly`. `sel.displayUnit` and `sel.stock` are the same
as a part's `s.displayUnit` and `s.stock`.

**That is all a command sees.** It never gets the rest of the design, the ids
of its shapes, layer names, variables, toolpaths, tools, the file name or
anything from rcamhub. Images are never given to a command. A ref means
something only during its run.

A shape is `readOnly` when it is locked, or when something else rebuilds it:
part of a plugin or built-in part, a linked block, a pattern, or a finger
joint. A command may read it and draw beside it, but not change or remove it.

### What a command can do

| Call | Does |
|---|---|
| `out.line(a, b)`, `out.circle(c, r)`, `out.rect(corner, {w, h})`, `out.polyline(points, {closed})`, `out.polygon({sides, center, radius, rotationDeg})`, `out.arc(c, r, startDeg, endDeg)`, `out.bezier(p0, p1, p2, p3)`, `out.point(p)` | draws a new shape, as `s` does in a part |
| `out.text(text, { at, size, angle, align, lineSpacing, font })` | draws new text. `font` must be the `font` of a selected text; leave it out for the default font |
| `out.edit(ref, fields)` | changes a selected shape. Its type stays; `fields` takes the fields in the table above, plus `construction` (not a rectangle's `cornerRadii`) |
| `out.replace(ref, (d) => { d.line(…); d.arc(…); })` | removes a selected shape and draws new ones in its place, with the drawing calls above on `d` |
| `out.remove(ref)` | removes a selected shape |

Throw an `Error` to decline the selection: the user sees your message and
nothing changes (`throw new Error("Select two lines")`).

### What RapidCAM checks, and what happens to the design

- **All or nothing.** The run is refused, and the design is left exactly as it
  was, when `run` throws, takes longer than **4 seconds**, or any one edit
  breaks a rule: a ref it was not given, a read-only shape, a shape changed
  twice, a number that is not finite, a field the type does not have. Each run
  is one undo step. If the user changes the design while a command is running,
  its result is not applied.
- **New shapes** go on the layer of the shape they replace, or else of the first
  selected shape, and into its group. Afterwards, what the command drew or
  changed is selected.
- **Constraints, dimensions and formulas on a shape the command changed,
  replaced or removed are removed**, and the message after the run says how
  many. Keeping them would mean solving them again, which could move shapes the
  user did not select. Undo brings them back.
- **Toolpaths** keep cutting a shape the command edited, and cut the shapes
  that replaced one.
- A polyline edited with the same number of points keeps its corners (fillets
  and chamfers). With a different number its corners are reset.
- The limits of a part's run apply: 50,000 calls and 500,000 points. At most
  10,000 shapes can be given to one run.

### What the user is told

Installing a plugin that has commands says so: "Its commands read and change
the shapes you select when you run them". The first time each command runs,
RapidCAM asks once whether it may read the selection, and asks again after the
plugin updates.

At install, and in `plugin-check`, each command runs once on **RapidCAM's test
selection**: one shape of each type it accepts, plus one read-only line. It may
decline the selection with its own message. If it answers with edits that break
a rule, the plugin is refused.

## Placement

With `placement: "centre"` (the default) you draw around `{ x: 0, y: 0 }` and
RapidCAM centres the part where it goes in the design.

With `placement: "stock"` you draw in the design's own coordinates, usually
from `s.stock`, and the part is left exactly where you put it. It is also
rebuilt by itself when the user resizes the blank. Use it for things tied to
the blank, like clamps along its edge.

## Where a plugin runs

A plugin runs in a sandbox. It has **no network, no files, no storage and no
access to the app, the design or other plugins**: only `s`, the numbers the
user typed and the blank's size. Every RapidCAM build checks that in Chrome and
Firefox with a plugin that tries each way out (`e2e/plugins.e2e.ts`).

A selection command is the one exception, and a narrow one: it is given a copy
of the shapes the user selected when they run it, and nothing else of the
design ([see above](#what-a-command-is-given)). Each run gets a worker of its
own, stopped when the run ends, so nothing it read stays in the sandbox for a
part or a post of the same plugin to find later. `e2e/selection-commands.e2e.ts`
runs a command that tries to read and change shapes that were not selected.

A run that takes longer than **4 seconds** is stopped, and the dialog says so.
One run may draw at most 50,000 shapes with 500,000 points between them and
declare 128 parameters; any text (names, labels, notes) is at most 500
characters. A call with a bad value, such as a radius that is not a number,
stops the run with a message naming the call.

A plugin is checked when you install it: it is loaded and every part is built
once with its default numbers. One that fails is not installed, and you see
why.

**The sandbox protects your designs and your computer, not your machine.** A
plugin can draw the wrong part or suggest a toolpath that cuts too deep, as any
design can. Install plugins from people you trust, and look at the preview and
the toolpaths before you cut.

## Sharing a plugin

Send the `.js` file, or a **`.zip` package** that also carries a README:

```
yourname.shelf-pins.zip
  plugin.js        the file that calls definePlugin
  README.md        optional; shown as plain text under "Read me" in the Plugins dialog
```

The two files may sit at the top of the zip or inside one folder (what zipping
the folder makes). The plugin file is `plugin.js`, or the zip's only `.js` file.
A package is checked exactly like a lone file.

### Updates from your GitHub repository

Set `repository` to your GitHub repo (`owner/name`), and RapidCAM offers people
your newer releases. Once a day at most, it asks GitHub for the repo's latest
release; when that is newer than what is installed, the user is told, and the
Plugins dialog shows **Update to …**. Nothing is installed until they click it.
**Check for updates** asks at once.

For an update to work:

- Tag the release with the version, `v1.2.0` or `1.2.0`, and set `version` in
  the file to the same number. A file whose version is not the tag's is refused.
- Keep `plugin.js` at the **top of the repo** at that tag. The app fetches
  `https://cdn.jsdelivr.net/gh/<owner>/<repo>@<tag>/plugin.js`, because a web page
  cannot download GitHub's release files (they send no CORS header). Attach a
  `.zip` to the release as well for people who install by hand.
- Keep the `id`. A file with another id is refused.
- The release notes are shown in the "Install plugin?" question, so write them
  for the person updating.

Versions are compared number by number (`1.10.0` is newer than `1.9.2`). A tag
that is not a plain dotted version, like `nightly` or `2.0.0-beta`, is never
offered.

An update goes through the same install check as a new plugin. But nobody has
reviewed it: it is whatever you tagged. Plugins on RapidCAM's list are updated
differently, below.

### Getting onto the plugin list

The **Browse** tab lists plugins from
[`public/plugins/index.json`](https://rapidcam.app/plugins/index.json), in
two groups: **Official** (written by RapidCAM) and **Community**. Each entry pins
one exact file:

```json
{
  "id": "yourname.shelf-pins",
  "name": "Shelf pin holes",
  "author": "Your Name",
  "description": "Rows of shelf-pin holes for a cabinet side.",
  "tier": "community",
  "version": "1.0.0",
  "url": "https://cdn.jsdelivr.net/gh/yourname/shelf-pins@v1.0.0/plugin.js",
  "sha256": "…the file's SHA-256, 64 hex digits…",
  "repository": "yourname/shelf-pins"
}
```

To be listed, open a pull request on `jennib/rapidcam` that adds your entry.
The `url` must be jsDelivr at a **release tag** (an address that never changes),
and `sha256` the hash of that file (`sha256sum plugin.js`, or
`Get-FileHash plugin.js` in PowerShell). The pull request is reviewed: the code is
read, and its parts are built and their toolpaths looked at.

A listed plugin installs and updates **only to the file on the list**. The app
downloads it and refuses it unless its hash matches, so what was reviewed is what
runs. To release an update, tag it and open a pull request that changes your
entry's `version`, `url` and `sha256`; people are offered it once that is merged
and live. A listed plugin's own repository is never asked for updates.

An entry is only matched to an installed plugin from the same place: if someone
installed a different plugin that happens to use your id, the list leaves it
alone.

## Sharing designs that use a plugin

Plugins are installed per browser (or per desktop app), never from a design or
a link.
Open a design that has a plugin part without the plugin, and the part is still
there, drawn as it was saved, and its toolpaths cut as they did. Only its
settings can't be changed until the plugin is installed: where its **Edit…**
button would be, the part names the plugin it needs. So send the plugin file
along with designs that use it.

Installed plugins are kept in the browser's storage, so clearing the site's
data removes them, and a private window forgets them when it closes. When the
browser won't store them at all, the Plugins dialog says so.

## Checking a plugin without the app

From a checkout of RapidCAM:

```
npm run cli -- plugin-check my-plugin.js
npm run cli -- plugin-check my-plugin.js --generator pin-rows --param count=4 -o pins.rcam
npm run cli -- plugin-check my-post.js --rcam examples/vcarve-sign.rcam
npm run cli -- plugin-check my-importer.js --tools my-library.atl
npm run cli -- plugin-check my-command.js --rcam my-design.rcam -o changed.rcam
npm run cli -- validate pins.rcam
npm run cli -- post pins.rcam
```

`plugin-check` runs the same checks as **Install from file…**, inserts each part
into a fresh design and reports what it draws: shapes, parameters, notes and
suggested toolpaths. `-o` writes that design, so `validate`, `post` and
`render` can check it like any other. For a post, it prints the post's program
for RapidCAM's test job; with `--rcam` the post also writes that design, and
every program goes through the post check, which exits with an error on any
finding. For an importer, `--tools` has it read that file, and the report lists
the tools the import preview would offer and each skipped record with its
reason. For a command, it reports what it did on RapidCAM's test selection;
with `--rcam` it also runs on that design with every shape selected, through
the same all-or-nothing run as the menu, and `-o` writes the changed design when
the plugin has no parts. The MCP server's `check_plugin` tool does the same for
an AI agent (its `rcam` argument, and `toolsFileBase64` with `toolsFileName`).

**These two run the plugin outside the sandbox**, in your own Node process: use
them on code you wrote or would run yourself.
