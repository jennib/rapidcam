/**
 * The Content-Security-Policy the app is served with, written once for both places
 * that send it: `vercel.json` (the website) and `main.ts` (the desktop app, on
 * `app://rapidcam`). `test/contentSecurityPolicy.test.ts` holds vercel.json to this
 * exact string, so the two cannot drift apart.
 *
 * REPORT-ONLY. Both places send it as `Content-Security-Policy-Report-Only`, which
 * logs a violation and lets the load through. Nothing here has yet been checked
 * against every feature with zero violations, so enforcing it would be a guess.
 * Known gaps the report will show: the lazy-loaded `ajv` compiles schemas with
 * `new Function` (src/io/aiCheck.ts), which needs `'unsafe-eval'`; and a font
 * fetched from a URL the user typed (src/core/fontManager.ts `loadFromUrl`) can
 * name any host, which `connect-src` cannot list. Promote to the enforcing header
 * only after those are closed and a run shows no violations.
 *
 * And not on public/plugin-sandbox.html. That page carries its own, stricter,
 * enforced policy in a meta tag, and needs what this one refuses: its inline
 * script (allowed there by hash) and blob: workers. Both places send this header
 * to every path, the sandbox page included, so enforcing it as written would stop
 * every plugin, and nothing would catch it: the e2e suite runs on the Vite dev
 * server, which sends neither header. Exclude that path first.
 *
 * Every origin below is one the app really talks to. Where it comes from:
 *   - Supabase: hub sign-in and tokens (src/io/hubAuth.ts)
 *   - rcamhub.com: opening and saving designs, the update check (src/io/rcamhub.ts)
 *   - PostHog: analytics, and its remote config from the `-assets` host (src/analytics.ts)
 *   - api.github.com: the update check's fallback (src/io/updateCheck.ts)
 *   - cdn.jsdelivr.net: font files for the Google catalogue (src/core/webFonts.ts)
 *   - fonts.googleapis.com / fonts.gstatic.com: the font preview list (src/ui/webFontDialog.ts)
 *   - cdn.buymeacoffee.com: the support badge (src/ui/aboutDialog.ts)
 *   - localhost / 127.0.0.1: the gSender and ncSender hand-off (src/core/prefs.ts defaults)
 *
 * Workers and blob URLs are fine under this policy: the two Web Workers are emitted
 * by Vite as same-origin module scripts (`worker-src 'self'`), and blob: is allowed
 * for images only (the G-code thumbnail, the design card), which `img-src` covers.
 */

const DIRECTIVES: readonly (readonly [string, readonly string[]])[] = [
  ["default-src", ["'self'"]],
  // `us-assets` is where PostHog fetches its lazy scripts (session replay, surveys)
  // from. Nothing is loaded from it unless the user has opted in to analytics.
  ["script-src", ["'self'", "https://us-assets.i.posthog.com"]],
  // The app sets inline `style=` attributes, so `'unsafe-inline'` is needed here.
  ["style-src", ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]],
  ["font-src", ["'self'", "https://fonts.gstatic.com"]],
  ["img-src", ["'self'", "data:", "blob:", "https://cdn.buymeacoffee.com"]],
  [
    "connect-src",
    [
      "'self'",
      "https://kwppgbnlorfoogchthls.supabase.co",
      "https://rcamhub.com",
      "https://us.i.posthog.com",
      "https://us-assets.i.posthog.com",
      "https://api.github.com",
      "https://cdn.jsdelivr.net",
      "http://localhost:*",
      "http://127.0.0.1:*",
    ],
  ],
  ["worker-src", ["'self'"]],
  ["object-src", ["'none'"]],
  ["base-uri", ["'self'"]],
  ["form-action", ["'self'"]],
  // Mirrors the X-Frame-Options: SAMEORIGIN the site already sends.
  ["frame-ancestors", ["'self'"]],
];

export const CONTENT_SECURITY_POLICY: string = DIRECTIVES.map(
  ([name, sources]) => `${name} ${sources.join(" ")}`,
).join("; ");
