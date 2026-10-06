# Launch kit

Drafts for telling people RapidCAM exists. **Nothing here has been posted.** Posting
under your name is yours to do; these are written so that it takes ten minutes.

> Not in `docs/` or `public/`: those are served. `ops/` is served by nothing.

## Why this exists

The last 30 days of consented analytics (2026-10-05) show about 40 visitors, nearly all
from a handful of Facebook shares, one Google search, one YouTube link and one post on
the Sienci forum. Consent is optional, so the real number is higher, but the order of
magnitude is the point: **almost nobody has seen this.** Features are not what is
missing. Of those ~40, about half opened a blank project and two reached G-code.

So the plan is the order a stranger meets things: a clear first minute (shipped in
the "first five minutes" change), then somewhere useful to land (the guides below), then
a reason to share, then a few honest posts.

## What is true and safe to say

Every line below is on rcamhub.com's landing page or in the app today. Say nothing
that is not on this list.

- Runs in the browser. Nothing to install, no account to look around.
- Draw with constraints and dimensions, so changing one number moves the whole part.
- V-carving, and inlay (pocket and plug) from one operation.
- Carve a greyscale picture or an STL as relief.
- Two-sided jobs: a second side lined up through registration holes.
- Rotary (4th axis) and laser jobs as well as a flat mill.
- Imports DXF (arcs stay arcs, and it asks the units), SVG, STL, pictures; drop a file
  on the window.
- Checks the G-code before it leaves: rapids below the stock, a plunge at cutting feed,
  a path through a clamp.
- G-code for GRBL, FluidNC, Marlin, Smoothieware, LinuxCNC.
- The `.rcam` file is plain JSON with a published schema.
- Warns before it makes a part you did not draw: a tool change your machine may not have
  (a plain GRBL controller stops on it), a pocket that clears a boss you meant to leave,
  a drill hole that will not be the size you drew, a two-sided job whose registration pins
  would be bored into the part.
- Nine step-by-step guides, each worked through in the app (see the next section).
  **Only once hub PR #8 is merged.**

**Do not write:** "free", "open source", a price, "replaces Fusion/Easel/Vectric", or a
claim about how accurate the run-time estimate is (it has never been measured against a
real machine; see the calibration files).

## The guides: link one, not the home page

Someone asking "how do I set my zero" will read a guide and may never open the home page, so
the guide is the better link. **They exist on rcamhub.com/learn only after hub PR #8 is merged
(the hub has no staging); check each URL loads before posting it.** Each was done step by step
in the real app, and doing it found a bug in eight of the nine, all fixed.

| guide | link | good for |
|---|---|---|
| Set your zero | rcamhub.com/learn/set-your-zero | anyone new to a router: the step beginners most often get wrong |
| From an SVG to G-code | rcamhub.com/learn/svg-to-gcode | the shortest path from a drawing to a program |
| Hold the part down with tabs | rcamhub.com/learn/hold-with-tabs | cutting a part out of a sheet |
| Cut a pocket from a DXF | rcamhub.com/learn/pocket-from-dxf | people arriving from Fusion or another CAD, with a DXF |
| Drill a ring of holes | rcamhub.com/learn/drill-a-ring | bolt circles and hole patterns |
| V-carve a sign | rcamhub.com/learn/v-carve-sign | the most shareable result |
| A box that resizes with one number | rcamhub.com/learn/parametric-box | showing what "parametric" buys |
| Cut both sides of a part with a flip | rcamhub.com/learn/cut-both-faces | two-sided parts (a recess underneath, a lid and a base): people who have been flipping by eye |
| Engrave a photo with a laser | rcamhub.com/learn/laser-photo | laser groups |

Match the guide to the room: set-your-zero or hold-with-tabs on the Sienci and Onefinity
groups (their members are mostly new to this), pocket-from-dxf where people talk about
Fusion, laser-photo in laser groups, v-carve-sign for Facebook (it photographs well).

## The one thing worth making first: a 45-second screen recording

No narration needed; captions are enough. Beats:

1. Open rapidcam.app. (0:00)
2. Drop an SVG on the window. It lands at the right size. (0:05)
3. Type a width in a dimension; the part follows. (0:12)
4. Toolpaths tab, add a V-carve, watch the 3D preview cut. (0:20)
5. Generate G-code; the pre-flight check says it is clean. (0:35)
6. End card: `rapidcam.app`. (0:42)

Every post below is better with it than without. A GIF cut of beats 3–4 alone works for
Facebook groups.

## Posts

Read each community's self-promotion rule first. **Say you made it** in the first line;
nobody forgives finding out later.

### r/hobbycnc, r/CNC (check the rules; some ban tool posts)

> **I made a browser-based CAD/CAM for hobby routers: constraint-driven drawings,
> V-carve, inlay, two-sided jobs. Looking for people to try it and tell me what breaks.**
>
> Disclosure: I'm the developer. It runs in the browser, nothing to install and no
> account to try it. You draw with dimensions and constraints, so changing one number
> re-solves the part (change the ply from 6 mm to 12 and the panels resize and the cut
> depth follows). It posts G-code for
> GRBL/FluidNC/Marlin/LinuxCNC and checks the program before it leaves: rapids below
> the stock, plunges at cutting feed, paths through clamps.
>
> I've only cut my own parts on it. I'd most like to hear from someone on a different
> machine than mine: does the G-code run, and what's missing?
>
> rapidcam.app

First comment (post it yourself, immediately): the video, plus "Happy to take
feature requests; the roadmap is whatever people actually ask for."

### Sienci forum (they have already sent a visitor), Carbide 3D forum, Onefinity group

Same text, shorter, and name their machine and controller in the first line: "Does the
G-code run on a LongMill / gSender?" A concrete question gets answers; a launch gets
silence.

### Hacker News: "Show HN"

> **Show HN: RapidCAM, a parametric CAD/CAM for CNC routers that runs in the browser**
>
> I built a 2D constraint solver (Levenberg–Marquardt, sparse normal equations), a CAM
> kernel (profiles, adaptive pockets, V-carve by offset-peeling, relief, rotary and
> two-sided) and a pre-flight G-code linter, all in TypeScript, running client-side. The
> design file is plain JSON with a published schema, so scripts and AI tools can write it.
>
> Happy to talk about how the solver stays stable under drags, or why the run-time
> estimate is only an estimate.

HN rewards technical depth and punishes marketing voice. Post on a weekday morning
(US Eastern). Do not ask anyone to upvote.

### Facebook groups (where the visitors already came from)

Short, with the GIF, one sentence on what it does, the link. Reply to every comment the
same day; the first replies decide whether the post lives.

## What to look at afterwards

- PostHog: `$pageview` by `$referring_domain`, then `project_new` → `tool_activated` →
  `gcode_generated`. Compare with the 2026-10-05 baseline (about 20 → 13 → 2 per month).
- rcamhub.com: Vercel → Analytics (cookieless; the app's consent doesn't apply to it).
- Questions people ask in replies are the roadmap. Write the repeated ones down.
