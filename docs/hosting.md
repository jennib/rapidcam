# Hosting and domains

Why `vercel.json` looks the way it does. It has none of this in it because
**`vercel.json` cannot carry comments** — Vercel validates it against a schema
with `additionalProperties: false`, so a `//` key (the trick `package.json`
tolerates) is not ignored, it fails the deployment with "Configuration error"
before anything builds. `test/vercelConfig.test.ts` catches that locally.

## The domains

| Host | Serves | Project |
|---|---|---|
| `rapidcam.app` | **this editor, RapidCAM** — the one canonical origin | this repo |
| `www.rapidcam.app` | nothing — redirects to `rapidcam.app` | this repo |
| `app.rcamhub.com` | nothing — redirects to `rapidcam.app` (it was the app, 2026-09-09 → 09-24) | this repo |
| `rcamhub.com` | the hub (designs, accounts), and the `.rcam` format's public contract | rcamhub |
| `editor.rapidcam.app` | GEditor, the G-code editor and simulator | separate project |

## The app must have exactly one origin

This is the constraint that drives most of the redirect rules.

Browser storage — `localStorage` and IndexedDB — is partitioned by **origin**.
An app reachable at both `rapidcam.app` and `www.rapidcam.app` does not have one
tool library, it has two, and which one a user sees depends on which address
they happened to type. There is no way to merge them afterwards.

So every rule that could leave the app answering on a second host instead sends
it to the canonical one — `www.` included, which the old rule caught as a side
effect and the move would otherwise have left serving a second copy.

The same fact is why moving the app does **not** carry anyone's data with it:
settings, the tool library and autosave on `app.rcamhub.com` stay there, and
`rapidcam.app` starts empty. Accepted when the move was decided; people bring
their work across as `.rcam` files. A cross-origin bridge was considered and
declined (it cannot carry the IndexedDB draft, and the iframe version does not
work at all under Chrome's storage partitioning).

## Signing in to the hub does not depend on the domain

The app used to ride the hub's `.rcamhub.com` session cookie, which only works
while the app is served from inside `rcamhub.com`. From `rapidcam.app` it is a
third-party cookie, and Safari and Firefox refuse it. So the app signs in with
**OAuth 2.1 + PKCE** (Supabase Auth, the hub's `/oauth/consent` page) and sends
a bearer token — see `src/io/hubAuth.ts`. That shipped, and was verified in
production from the desktop app, BEFORE the move; it is what made the move
safe.

## The contract paths stay on the hub's apex

`/schema/*`, `/docs/*`, `/examples/*`, `/llms.txt`, `/llms-full.txt` and
`/rcam-merge.mjs` answer on `rcamhub.com`, not on the app's domain.

A JSON Schema `$id` is a permanent identifier — `rcam-v3.schema.json` declares
`https://rcamhub.com/schema/rcam-v3.schema.json` — and those documents describe
the **format**, which outlives any particular editor URL. That held up: the app
has now moved twice, and the `$id` never did.

**How it works:** the rcamhub project owns `rcamhub.com` and *rewrites* those
paths to this app, e.g.

```json
{ "source": "/schema/:p*", "destination": "https://rapidcam.app/schema/:p*" }
```

A rewrite, not a redirect, and not a copy — which matters. This repo stays the
single source of truth: it is still what generates the schema, `llms.txt` and
the docs (see `aiDocsPlugin` in `vite.config.ts`), so there is no second copy to
drift. You can confirm it is still a rewrite rather than a duplicate: the
response carries this project's own CORS and cache headers, and its
`X-Vercel-Id` shows the extra proxy hops.

**The rewrite destinations must name `rapidcam.app` directly.** Pointed at
`app.rcamhub.com` they still work, but every contract fetch then passes through
a 308 — and the `$id` stops resolving in zero hops.

The same contract is also mirrored, file for file, to a public
**`rcam-format`** repository (`github.com/jennib/rcamhub-rcam-format`) under
CC0/MIT, so the format can be adopted without opening this application. The
mirror is derived — `.github/workflows/publish-format.yml` stages it after CI
passes — so this repo remains the one place the format is authored, and the
rewrite above stays the one place it is served.

**Nothing in this repo's `vercel.json` handles the apex.** Requests for
`rcamhub.com` reach the rcamhub project and never arrive here, so a rule for
that host would be dead config. `test/vercelConfig.test.ts` fails if one
appears.

## The old addresses

`app.rcamhub.com` and `www.rapidcam.app` redirect to `rapidcam.app` with the
path intact (308). Each host has TWO rules, `/` and `/:path*`: on Vercel
`/:path*` does not match the root, and every share link is a request for `/`.

Share links survive the hop. A share link carries its whole design in the URL
**fragment**, and a fragment is never sent to the server; the browser re-applies
it to the redirect target when the target has no fragment of its own. So
`app.rcamhub.com/#d=…` lands on `rapidcam.app/#d=…` with the design intact.
`e2e/share-open.e2e.ts` drives exactly that, with a control that shows it
failing.

"Permanent" here does not mean browsers pin it forever: Vercel sends these with
`Cache-Control: public, max-age=0, must-revalidate`, so a browser asks again
each time. That is what let the previous redirect — `rapidcam.app` to
`app.rcamhub.com`, also a 308 — be reversed without leaving anyone in a loop.
Checked with `curl -I` before reversing it.

Old file names redirect to their new ones, because other sites and people's
configs point at them: `/rapidcam-merge.mjs` → `/rcam-merge.mjs` (a
`git config merge.rcam.driver` line from before the first rename), and
`/rcam-og.png`, `/rcam-logo.svg`, `/rcam-logo.png` → their `rapidcam-` names.

## The host patterns are anchored and escaped on purpose

Vercel documents `has[].value` as a regex, but not clearly as an *anchored* one.
The `^…$` anchors are redundant if Vercel anchors and load-bearing if it does
not. The dots must be escaped (`\\.` in the JSON): unescaped, `^app.rcamhub.com$`
also matches `appXrcamhub.com`. That escaping has been eaten on the way into
config three times — once while writing these very rules — so the test checks
what the patterns MATCH, never how they are spelled.

After changing domains, confirm the app answers and the old hosts redirect:

```sh
curl -sS -o /dev/null -w "%{http_code} %{redirect_url}\n" https://rapidcam.app/
# must print: 200
curl -sS -o /dev/null -w "%{http_code} %{redirect_url}\n" https://app.rcamhub.com/foo
# must print: 308 https://rapidcam.app/foo
```
