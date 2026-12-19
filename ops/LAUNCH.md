# Launch kit

Drafts for telling people RapidCAM exists. Posting under your name is yours to do. Each
post is written so it takes about ten minutes.

> Not in `docs/` or `public/`, because those are served. Nothing serves `ops/`. **The repo
> is public**, so anything written here can be read by anyone: drafts only, never
> account details.

**Refreshed for 2.15, 2026-12-19, at the start of a feature freeze.** For about 30
days, distribution comes before features. The plan is one community a week, below.

## Why this exists

Weekly visitors to rapidcam.app and the desktop app, PostHog, 2026-10 to 2026-12:

| | mid-Oct | Nov | Dec |
|---|---|---|---|
| distinct visitors a week | 10–28 | 6–15 | 3–16 |
| people reaching G-code a week | 3–4 | 0–4 | 0–1 |

Since 2026-12-16, analytics is on by default (#524), so December's numbers are closer
to complete than the earlier months'. About six people have come back on four or more
separate days. The app works for the few who find it. **Almost nobody finds it.** In ten
weeks, twelve releases did not change that.

## What is true and safe to say

Every line below is in the app today (2.15). Say nothing that is not on this list.

- Runs in the browser. Nothing to install, no account needed to look around. Also a
  Windows desktop app on the Microsoft Store.
- Draw with constraints and dimensions, so changing one number moves the whole part.
- Finger joints between panels: click two edges and the joint stays live when the
  panels resize.
- V-carving, and inlay (pocket and plug) from one operation.
- Carve a greyscale picture or an STL as relief.
- Two-sided jobs: the second side lines up through registration holes.
- Nest parts onto sheets, and tile a job bigger than the bed (Stitch).
- Rotary (4th axis), laser and tufting jobs, as well as a flat mill. A picture becomes a
  tufted rug with one yarn per colour.
- Imports DXF (arcs stay arcs, and it asks about units when the file doesn't say), SVG,
  STL and pictures. You can drop a file on the window.
- Pick your machine from a list of 47 routers and its bed travel is filled in.
- The first export asks which controller runs your machine (GRBL, grblHAL and FluidNC
  are preselected).
- G-code for GRBL/grblHAL/FluidNC, LinuxCNC and Smoothieware mills, and GRBL, LinuxCNC,
  Marlin and Smoothieware lasers. A plugin adds Mach3/UCCNC.
- Checks the G-code before it leaves, and lights up the shape at fault:
  - rapids below the stock
  - a plunge at cutting feed
  - a path through a clamp
  - a pocket that clears a boss you meant to keep
  - a drill hole that won't come out the size you drew
  - a tool change a plain GRBL controller would stop on
- Interface in English, Spanish, French, German, Japanese and Chinese.
- The `.rcam` file is plain JSON with a published schema.
- Nine step-by-step guides on rcamhub.com/learn, each one worked through in the app.

**Do not write:**
- "free", "open source" or a price. The licence is proprietary, and the source being
  readable doesn't make it open source.
- "replaces Fusion/Easel/Vectric".
- Any claim about how accurate the run-time estimate is. It has never been measured
  against a real machine.
- That **Send to machine** over USB is proven on hardware. It has run against a grblHAL
  simulator only (#371, #373).

## The guides: link a guide, not the home page

Someone asking "how do I set my zero" will read a guide and may never open the home
page, so the guide is the better link. All nine loaded (200) on 2026-12-19. Hub PR #26
brings their steps up to date with 2.15; **merge it before the first post**.

| guide | link | good for |
|---|---|---|
| Set your zero | rcamhub.com/learn/set-your-zero | anyone new to a router: the step beginners most often get wrong |
| From an SVG to G-code | rcamhub.com/learn/svg-to-gcode | the shortest path from a drawing to a program |
| Hold the part down with tabs | rcamhub.com/learn/hold-with-tabs | cutting a part out of a sheet |
| Cut a pocket from a DXF | rcamhub.com/learn/pocket-from-dxf | people arriving from Fusion or another CAD, with a DXF |
| Drill a ring of holes | rcamhub.com/learn/drill-a-ring | bolt circles and hole patterns |
| V-carve a sign | rcamhub.com/learn/v-carve-sign | the most shareable result |
| A box that resizes with one number | rcamhub.com/learn/parametric-box | showing what "parametric" buys |
| Cut both sides of a part with a flip | rcamhub.com/learn/cut-both-faces | two-sided parts: people who have been flipping by eye |
| Engrave a photo with a laser | rcamhub.com/learn/laser-photo | laser groups |

## Schedule: one community a week

One at a time, so that a jump in PostHog's `$referring_domain` can be traced to its
post, and so that every reply gets answered the same day.

| week of | where | link | post |
|---|---|---|---|
| 2026-12-21 | Sienci forum (LongMill, gSender) | set-your-zero | Sienci forum |
| 2026-12-28 | r/hobbycnc | rapidcam.app | Reddit |
| 2027-01-04 | Tufting communities (r/Tufting, tufting Facebook groups) | rapidcam.app | Tufting |
| 2027-01-11 | Onefinity / Carbide 3D forums | parametric-box or v-carve-sign | Sienci forum, with their machine named |

Facebook groups (where the first visitors came from) fit any week. Use the GIF.
**Hacker News waits** (see the note below).

## The one thing worth making first: a 45-second screen recording

No narration needed; captions are enough. Beats:

1. Open rapidcam.app. (0:00)
2. Drop an SVG on the window. It lands on the material at the right size. (0:05)
3. Type a width in a dimension; the part follows. (0:12)
4. Toolpaths tab, add a V-carve, watch the 3D preview cut. (0:20)
5. Generate G-code; the pre-flight check says it is clean. (0:35)
6. End card: `rapidcam.app`. (0:42)

Every post below is better with it. A GIF of beats 3–4 alone works for Facebook groups.

## Posts

Read each community's self-promotion rule first. **Say you made it** in the first line;
nobody forgives finding out later.

### Sienci forum (they have already sent visitors)

> **Does the G-code from my CAD/CAM run on your LongMill?**
>
> Disclosure: I made RapidCAM, a CAD/CAM for hobby routers that runs in the browser
> (rapidcam.app, no account needed). On your first export it asks which controller you
> run; GRBL is preselected and covers gSender. It checks the program before it leaves
> (rapids below the stock, plunges at cutting feed, a tool change GRBL would stop on).
>
> I've cut my own parts with it, but I'd like to hear from someone with a different
> machine: does the program run in gSender, and what's missing? If you're new to setting
> zero, this walk-through may help either way: rcamhub.com/learn/set-your-zero

For the Onefinity and Carbide 3D forums, use the same text with their machine and
sender in the title. A concrete question gets answers; a launch announcement gets silence.

### r/hobbycnc, r/CNC (check the rules; some ban tool posts)

> **I made a browser-based CAD/CAM for hobby routers: dimensions that drive the part,
> V-carve, inlay, finger joints, two-sided jobs. Looking for people to tell me what breaks.**
>
> Disclosure: I'm the developer. It runs in the browser, with nothing to install and no
> account to try it. You draw with dimensions and constraints, so changing one number
> re-solves the part: change the ply from 9 mm to 12 and the box panels resize and the
> cut depth follows. It posts G-code for GRBL/grblHAL/FluidNC, LinuxCNC and Smoothieware,
> and checks the program before it leaves: rapids below the stock, plunges at cutting
> feed, paths through clamps.
>
> I've only cut my own parts with it. I'd most like to hear from someone on a different
> machine: does the G-code run, and what's missing?
>
> rapidcam.app

Post a first comment yourself, straight away: the video, plus "Feature requests
welcome; the roadmap is whatever people actually ask for."

### Tufting (the one place people already came to us)

> **I made a tool that turns a picture into a tufting-gun program for a CNC frame, one
> yarn per colour.**
>
> Disclosure: I'm the developer. Drop a picture in, pick how many yarn colours, and
> RapidCAM traces each colour into fill rows and writes the program, with a pause (or a
> tool change) between yarns. It runs in the browser: rapidcam.app. People running it on
> their own frames have already shaped how it turns and stops the gun. I'd like to hear
> from more frames: what works, what doesn't?

Before posting, check the tufting note in memory (`tufting-machine-type.md`) for which
frames have reported. **Don't name a frame or person without their OK.**

### Hacker News: "Show HN". HOLD.

Hold it until (a) a hardware report exists from someone else's machine and (b) the
licence question has an answer ready. The repo is public and the licence is
proprietary, and HN will ask about that first. You get one shot at it.

> **Show HN: RapidCAM, a parametric CAD/CAM for CNC routers that runs in the browser**
>
> I built a 2D constraint solver (Levenberg–Marquardt, sparse normal equations), a CAM
> kernel (profiles, adaptive pockets, V-carve by offset-peeling, relief, rotary and
> two-sided) and a pre-flight G-code linter, all in TypeScript, running client-side. The
> design file is plain JSON with a published schema, so scripts and AI tools can write it.

HN rewards technical depth and punishes a marketing voice. Post on a weekday morning,
US Eastern time. Don't ask anyone to upvote.

## What to look at afterwards

- PostHog: `$pageview` by `$referring_domain` the week of each post, then
  `project_new` → `tool_activated` → `gcode_generated`. Compare with the table above.
- rcamhub.com: Vercel → Analytics (cookieless).
- The questions people ask in replies are the roadmap. Write down the ones that repeat:
  under the freeze, they are the only features that get built.
