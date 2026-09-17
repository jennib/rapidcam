# Hosting and domains

Why `vercel.json` looks the way it does. It has none of this in it because
**`vercel.json` cannot carry comments** — Vercel validates it against a schema
with `additionalProperties: false`, so a `//` key (the trick `package.json`
tolerates) is not ignored, it fails the deployment with "Configuration error"
before anything builds. `test/vercelConfig.test.ts` now catches that locally.

## Three domains, one app

| Host | Serves | Project |
|---|---|---|
| `rcamhub.com` | the landing site, and the `.rcam` format's public contract | landing (eventually) |
| `app.rcamhub.com` | this editor | this repo |
| `editor.rapidcam.app` | GEditor, the G-code editor and simulator | separate project |
| `rapidcam.app` | nothing — redirects to the app | this repo |

## The app must have exactly one origin

This is the constraint that drives most of the redirect rules.

Browser storage — `localStorage` and IndexedDB — is partitioned by **origin**.
An app reachable at both `rcamhub.com` and `app.rcamhub.com` does not have one
tool library, it has two, and which one a user sees depends on which address
they happened to type. There is no way to merge them afterwards.

So every rule that could leave the app answering on a second host instead sends
it to the canonical one.

The same fact is why the rename's storage migration (`src/core/storageMigration.ts`)
does **not** rescue data from `rapidcam.app`: renaming keys moves data within an
origin, and the domain change crosses one. Carrying it over would need a page
served from the old origin that reads storage and posts it across in an iframe.
That does not exist.

## The contract paths stay on the apex

`/schema/*`, `/docs/*`, `/examples/*`, `/llms.txt`, `/llms-full.txt` and
`/rcam-merge.mjs` answer on `rcamhub.com`, not under `app.`.

A JSON Schema `$id` is a permanent identifier — `rcam-v3.schema.json` declares
`https://rcamhub.com/schema/rcam-v3.schema.json` — and those documents describe
the **format**, which outlives any particular editor URL. Putting them under the
app would mean moving them again the next time the app moves.

**How that works today:** the landing project owns `rcamhub.com` and *rewrites*
those paths to `app.rcamhub.com`, e.g.

```json
{ "source": "/schema/:p*", "destination": "https://app.rcamhub.com/schema/:p*" }
```

A rewrite, not a redirect, and not a copy — which matters. This repo stays the
single source of truth: it is still what generates the schema, `llms.txt` and
the docs (see `aiDocsPlugin` in `vite.config.ts`), so there is no second copy to
drift. You can confirm it is still a rewrite rather than a duplicate: the
response carries this project's own CORS and cache headers, and its
`X-Vercel-Id` shows the extra proxy hops.

The same contract is also mirrored, file for file, to a public
**`rcam-format`** repository (`github.com/jennib/rcamhub-rcam-format`) under CC0/MIT,
so the format can be adopted without opening this application. The mirror is
derived — `.github/workflows/publish-format.yml` stages it after CI passes —
so this repo remains the one place the format is authored, and the rewrite
above stays the one place it is served.

**Nothing in this repo's `vercel.json` handles the apex.** Requests for
`rcamhub.com` reach the landing project and never arrive here, so a rule for
that host would be dead config. If the apex is ever pointed back at this
project, the rules to add are a `/` redirect plus a catch-all that excludes the
contract paths:

```json
{ "source": "/:path((?!schema/|docs/|examples/|llms|rcam-merge\.mjs).*)",
  "has": [{ "type": "host", "value": "^rcamhub\.com$" }],
  "destination": "https://app.rcamhub.com/:path", "permanent": false }
```

Temporary (307), because an apex arrangement is the kind of thing that moves
again, and a cached permanent redirect is painful to undo.

**The apex is the primary, not `www`.** `www.rcamhub.com` redirects to it. That
direction is deliberate: it matches the schema `$id`, the landing page's own
canonical, and every URL written into the app, the docs and `llms.txt`. Flipping
it would leave the `$id` resolving through a hop.

## The old domain

`rapidcam.app` redirects to `app.rcamhub.com` with the path intact, permanently
(308 — this one really is permanent).

Share links survive that hop. A share link carries its whole design in the URL
**fragment**, and a fragment is never sent to the server; the browser re-applies
it to the redirect target when the target has no fragment of its own. So
`rapidcam.app/#d=…` lands on `app.rcamhub.com/#d=…` with the design intact —
for as long as `rapidcam.app` stays pointed at this project.

`/rapidcam-merge.mjs` redirects to `/rcam-merge.mjs`, because people have a
`git config merge.rcam.driver` line pointing at a file they downloaded from the
old path.

## The host patterns are anchored on purpose

Vercel documents `has[].value` as a regex, but not clearly as an *anchored* one.
Unanchored, `rcamhub\.com` also matches `app.rcamhub.com` — which would point
the app's own catch-all at itself and loop forever. The `^…$` anchors are
redundant if Vercel anchors and load-bearing if it does not.

After attaching a domain, confirm the app is not redirecting to itself:

```sh
curl -sS -o /dev/null -w "%{http_code} %{redirect_url}\n" https://app.rcamhub.com/
# must print: 200
```
