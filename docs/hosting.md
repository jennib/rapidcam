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
| `editor.rcamhub.com` | GEditor, the G-code editor and simulator | separate project |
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

Right now this repo generates and serves them (see `aiDocsPlugin` in
`vite.config.ts`). Two ways to keep the apex answering:

1. **Now:** attach `rcamhub.com` to this project. The redirect rules already
   exclude those paths, so the apex serves them and sends everything else to
   `app.rcamhub.com`.
2. **Once the landing site exists:** move `rcamhub.com` to that project and have
   it rewrite those paths back here, e.g.
   `{ "source": "/schema/:p*", "destination": "https://app.rcamhub.com/schema/:p*" }`.

The apex catch-all is a **307, not a 308**, precisely so that step 2 is possible:
a permanent redirect would sit in browser caches long after the landing site
took over.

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
