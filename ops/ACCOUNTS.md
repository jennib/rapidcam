# Accounts, sign-ins and IDs

Where everything RapidCAM runs on lives, which account signs in to it, and the
IDs you need to find your way back.

> **No passwords or secret values in this file, ever.** They live in your
> password manager, and CI secrets live in GitHub (names listed below; GitHub
> never shows a value again). Account names and IDs are here because they are
> what you lose track of. Most are not secret, but none belongs in public.
>
> **Keep this file out of `docs/` and `public/`.** Everything in `docs/*.md` is
> served publicly at `rapidcam.app/docs/<name>.md` (`aiDocsPlugin` in
> `vite.config.ts`), and `public/` is the website. `ops/` is served by nothing
> and packaged into nothing.

Last checked: 2026-09-25. **(fill in)** marks something the repo can't tell us.

---

## Things that expire: put these in a calendar

| When | What | What breaks | Fix |
|---|---|---|---|
| **2028-09-25** | Entra client secret `github-actions` on app `rapidcam-release` | Nothing today: Store submission from CI is blocked (see Microsoft below) | entra.microsoft.com → App registrations → rapidcam-release → Certificates & secrets |
| **(fill in)** | GitHub token `RELEASES_TOKEN` (fine-grained) | Publishing a release stops reaching the public downloads repo; rcamhub.com/download goes stale | github.com/settings/personal-access-tokens → regenerate, then update the repo secret |
| **(fill in)** | GitHub token `FORMAT_MIRROR_TOKEN` (fine-grained) | The public `.rcam` format repo stops updating after merges | same place |
| Every year **(fill in)** | Domains `rapidcam.app`, `rcamhub.com` | The site | registrar **(fill in)** |

---

## GitHub: account `jennib`

| Repo | Visibility | What it is |
|---|---|---|
| `jennib/rapidcam` | private | The app. The source of truth for everything, including the format. |
| `jennib/rcamhub` | private | rcamhub.com (Next.js + Supabase). Merging to `main` deploys the hub straight to production; there is no staging. |
| `jennib/rapidcam-releases` | **public** | Releases only, no source. Filled by `.github/workflows/mirror-release.yml` when you publish a release. rcamhub.com/download reads it. |
| `jennib/rcamhub-rcam-format` | **public** | The `.rcam` format mirror. Written by `publish-format.yml`; never edit it by hand. |
| `jennib/GEditor` | public | The G-code editor at editor.rapidcam.app. |

**Secrets on `jennib/rapidcam`** (Settings → Secrets and variables → Actions):

| Name | Kind | Used by | Notes |
|---|---|---|---|
| `RELEASES_TOKEN` | secret | `mirror-release.yml` | Fine-grained PAT: Contents read/write on `jennib/rapidcam-releases` **only** |
| `FORMAT_MIRROR_TOKEN` | secret | `publish-format.yml` | Fine-grained PAT (or deploy key) for `jennib/rcamhub-rcam-format` |
| `FORMAT_MIRROR_REPO` | variable | `publish-format.yml` | `jennib/rcamhub-rcam-format` |
| `PARTNER_CENTER_CLIENT_ID` | secret | **nothing yet** | Set 2026-09-25 for Store automation, which turned out to be blocked. Kept for if it's ever unblocked. |
| `PARTNER_CENTER_CLIENT_SECRET` | secret | **nothing yet** | Same. Expires 2028-09-25. |

`jennib/rcamhub` has no GitHub secrets; its configuration is in Vercel.

---

## Vercel: team `jennibgmailcoms-projects` (Hobby plan)

Sign-in: **(fill in)**, e.g. which GitHub or email login.

| Project | Domains | Branches |
|---|---|---|
| `rapidcam` | `rapidcam.app`, `www.rapidcam.app` and `app.rcamhub.com` (both redirect to rapidcam.app) | **Production branch = `production`** (changed from `main` 2026-09-25). `next.rapidcam.app` = **staging**, assigned to branch `main` |
| `rcamhub` | `rcamhub.com` | `main` = production |
| `g-editor` | `editor.rapidcam.app` | |

- Shipping to rapidcam.app is `npm run promote -- --yes`; without `--yes` it only reports (see CLAUDE.md, "Deploying"). Roll back with Vercel's **Instant Rollback**.
- Staging (next.rapidcam.app) sits behind **Vercel Authentication**: you see it only when signed in to Vercel. Signed out, or from curl, it's a 302 to vercel.com/sso-api, which is expected.
- DNS for rapidcam.app is valid on Vercel; `next.rapidcam.app` needed no DNS record. Registrar **(fill in)**.

**Environment variables:**
- `rapidcam`: `VITE_POSTHOG_KEY` (production). Preview/staging has no key of its own yet; optional.
- `rcamhub`: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (**secret**, full database access), `NEXT_PUBLIC_ENABLE_GOOGLE_AUTH` (production only), `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN`, `GOOGLE_SITE_VERIFICATION`, and the desktop update notice's two switches: `DESKTOP_UPDATE_MESSAGE` (an optional line every installed desktop copy shows) and `DESKTOP_UPDATE_OFF=1` (silences the notice everywhere, e.g. while a bad release is pulled). What each does: rcamhub's README.

---

## Supabase: the hub's database and sign-in

- Production project: `kwppgbnlorfoogchthls` (`https://kwppgbnlorfoogchthls.supabase.co`). Sign-in: **(fill in)**.
- **OAuth app for RapidCAM** (Authentication → OAuth Apps): client ID `8b3a2419-a5ae-468c-b7e0-28b4b4461902`, public client, PKCE, dynamic registration OFF.
  Redirect URIs, which must match **exactly** (no wildcards; OAuth 2.1 forbids them):
  `https://rapidcam.app/`, `https://next.rapidcam.app/`, `https://app.rcamhub.com/`, `http://localhost:5173/`.
  The desktop app uses `https://rapidcam.app/` too; its main process catches the redirect.
- A **new app address needs two changes**: its redirect URI here, **and** an entry in the hub's `TOKEN_APP_ORIGINS` (`rcamhub/lib/cors.ts`). With only the first, sign-in succeeds and then says "rcamhub did not recognise the account" (found 2026-09-25, jennib/rcamhub#4).
- Staging uses the **production** hub and database. Designs saved from staging are real.
- User sign-in on the hub: email and password, plus Google.

---

## PostHog: crash and usage reports

- US cloud (`api_host: https://us.i.posthog.com`, `src/analytics.ts`).
- The project key is `VITE_POSTHOG_KEY` (Vercel env; `.env` locally). Sign-in: **(fill in)**.

---

## Microsoft: the Store listing

**Partner Center** (partner.microsoft.com), developer account:
- Sign in with **`jenni.b@gmail.com`** (personal Microsoft account). It's signed in in **Firefox**; Chrome needs its own sign-in.
- **Account type: Individual.** It can't be converted to Company. This is why Store submission can't be automated: there's nowhere to give an Entra app a Partner Center role.
- Seller ID `96246180`
- Windows publisher ID `CN=6F0351A1-3F1F-4EE1-A5CA-B093E42D4EBB`, which is the `publisher` in `electron-builder.store.config.mjs`
- Windows phone publisher ID `7f207395-9310-464e-b268-ac33315c1bec`

**The RapidCAM listing:**
- Store ID `9PN773VNMLLD`: https://apps.microsoft.com/detail/9PN773VNMLLD
- Package identity `JennB.Rapidcam`, publisher display name `Jenn B`, reserved name **RapidCAM** (case matters: "Rapidcam" was a separate reservation that had to be swapped out).
- First submission, 2.0.0, sent 2026-09-25 and in certification at time of writing. Partner Center allows one submission in flight.
- **The listing text** (description, features, screenshot captions, which image goes where) is in [`STORE_LISTING.txt`](STORE_LISTING.txt), ready to paste. The images themselves are in `release/store-listing/` on the PC that made them (gitignored, about 9 MB; they can be regenerated).
- **How a Store update works:** tag a release → the draft release on `jennib/rapidcam` gets `RapidCAM-<version>-store.appxbundle` (x64 + arm64) → download it → Partner Center → RapidCAM → new submission → Packages → upload → submit. The mirror keeps the bundle out of public downloads.

**Microsoft Entra tenant** (made 2026-09-25 for the attempt at CI publishing):
- `TuttiStudios.onmicrosoft.com` (permanent name), tenant ID `594aaf63-598b-40de-8ae1-13c8f7445206`
- Admin: **`JenniferBeidas@TuttiStudios.onmicrosoft.com`**, **Global admin**. The password is in your password manager; turn on two-step sign-in (Authenticator).
- Linked to the Partner Center account (Account settings → Tenants).
- Its creation also made a Microsoft **billing account** for Tutti Studios; a card may be saved on it. It has no subscriptions. To check: admin.microsoft.com → Billing → Your products, which should list none.
- App registration **`rapidcam-release`**: client ID `598d2d86-e993-4fd9-a628-0706890e1c50`, object ID `9e8b7de6-c118-465c-a71f-618fa770b2e1`, "My organization only". Secret `github-actions` expires **2028-09-25**. **It has no Partner Center role, so it can't publish.**
- To unblock automatic publishing: ask Microsoft support (aka.ms/windowsdevelopersupport) whether an individual account can use the Store submission API, or open a Company account and transfer the app.

---

## Apple

No Apple Developer ID. Mac builds are ad-hoc signed ("Open Anyway"); see `electron/README.md`.

---

## Local machine notes

- On this Windows PC, electron-builder sometimes can't write into the repo's `release/` folder (`EPERM ... rename win-unpacked.tmp`). Something locks the fresh files. Build with `-c.directories.output=<a folder outside the repo>`. CI is unaffected.
