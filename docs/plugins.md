# Writing a RapidCAM plugin

A plugin adds **parts to the Insert menu**: a shape you set up with a few
numbers, like the built-in Finger-Joint Box and Spur Gear. It places them in the
design, can suggest toolpaths for them, and stays editable: select the part,
click **Edit…**, change a number and it is rebuilt where it sits.

That is all plugin API 1 does. A plugin cannot add commands, change existing
geometry, write G-code or change the app.

- Install: **Insert → Plugins… → Install from file…**, then pick the `.js` file.
- Worked example: [`example-flange.js`](https://rapidcam.app/plugins/example-flange.js),
  a round flange with a ring of bolt holes. Read it next to this guide.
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

| Field | |
|---|---|
| `kind` | `"profile-outside"`, `"profile-inside"`, `"pocket"`, `"engrave"` or `"drill"` |
| `depth` | millimetres, negative (`-6` is 6 mm deep), or `"through"` for the stock's full thickness |
| `toolDiameter` | optional; the cutter size in mm, or the hole size for `drill` |
| `stepdown` | optional; mm per pass |
| `cornerStyle` | optional; `"dogbone"` or `"tbone"` relief in inside corners |
| `tabs: false` | optional; no hold-down tabs on a through outside profile |

### What `s` tells you

- `s.stock`: the blank, in mm: `{ x, y, width, height, thickness }`.
- `s.displayUnit`: `"mm"` or `"in"`, the unit the user works in.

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

## Sharing designs that use a plugin

Plugins are installed per browser (or per desktop app), never from a design.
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
npm run cli -- validate pins.rcam
npm run cli -- post pins.rcam
```

`plugin-check` runs the same checks as **Install from file…**, inserts each part
into a fresh design and reports what it draws: shapes, parameters, notes and
suggested toolpaths. `-o` writes that design, so `validate`, `post` and
`render` can check it like any other. The MCP server's `check_plugin` tool does
the same for an AI agent.

**These two run the plugin outside the sandbox**, in your own Node process: use
them on code you wrote or would run yourself.
