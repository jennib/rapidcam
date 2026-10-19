// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * rcamhub sign-in by OAuth 2.1 + PKCE (src/io/hubAuth.ts) — the replacement for
 * riding the `.rcamhub.com` cookie, which stops working once the app leaves
 * rcamhub.com. What each test guards is a way this fails SILENTLY: a wrong
 * challenge is only refused by the server, a lost refresh token signs the user
 * out for no visible reason, and a mismatched `state` accepted would complete
 * someone else's sign-in.
 */

type HubAuth = typeof import("../src/io/hubAuth");
let auth: HubAuth;

/** Where the page "is": sign-in is only offered on an origin registered with the OAuth client. */
const setPageUrl = (url: string) =>
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(url);

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("VITE_RAPIDCAM_OAUTH_CLIENT_ID", "client-123");
  vi.stubEnv("VITE_SUPABASE_URL", "https://sb.example");
  localStorage.clear();
  // happy-dom's default page is localhost, which the cookie tests below rely on. Tests that
  // exercise sign-in choose their own origin.
  setPageUrl("http://localhost:3000/");
  auth = await import("../src/io/hubAuth");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tokens = (
  over: Partial<{ accessToken: string; refreshToken: string; expiresAt: number }> = {},
) =>
  localStorage.setItem(
    StorageKeys.hubAuth,
    JSON.stringify({
      accessToken: "A1",
      refreshToken: "R1",
      expiresAt: Date.now() + 3_600_000,
      ...over,
    }),
  );

const tokenResponse = (a: string, r: string) =>
  new Response(JSON.stringify({ access_token: a, refresh_token: r, expires_in: 3600 }), {
    status: 200,
  });

describe("PKCE", () => {
  it("matches RFC 7636's own worked example", async () => {
    expect(await auth.pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("a verifier is 43 url-safe characters, and never the same twice", () => {
    const a = auth.randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(auth.randomToken()).not.toBe(a);
  });
});

describe("the popup's side: consumeOAuthCallback", () => {
  const at = (search: string) => history.replaceState(null, "", `/${search}`);

  it("an ordinary page load is not a callback", () => {
    at("");
    expect(auth.consumeOAuthCallback()).toBe(false);
    at("?code=abc"); // no state: not an authorization response
    expect(auth.consumeOAuthCallback()).toBe(false);
  });

  it("relays code + state to the opener and scrubs them from the URL", async () => {
    at("?code=abc&state=s1");
    vi.spyOn(window, "close").mockImplementation(() => {});
    const got = new Promise<unknown>((resolve) => {
      const ch = new BroadcastChannel("rapidcam-oauth");
      ch.onmessage = (e) => {
        ch.close();
        resolve(e.data);
      };
    });
    expect(auth.consumeOAuthCallback()).toBe(true);
    expect(await got).toEqual({ search: "?code=abc&state=s1" });
    expect(location.search).toBe("");
  });
});

/**
 * Supabase accepts a redirect URI only if it is registered on the OAuth client, and answers
 * anything else, at /authorize, with a bare `{"code":400,"msg":"invalid redirect_uri"}` page in
 * the popup. The app cannot read that page (it is another origin) and the person cannot act on
 * it, so the app has to know which addresses can sign in and say so BEFORE opening the window.
 * Found when someone tried "Save to rcamhub" on a *.vercel.app deployment URL.
 */
describe("where sign-in can work", () => {
  const registered = [
    "https://rapidcam.app",
    "https://next.rapidcam.app",
    "https://app.rcamhub.com",
    "http://localhost:5173",
  ];
  const unregistered = [
    "https://rapidcam-abc123-jennibs-projects.vercel.app",
    "https://rapidcam-git-main-jennibs-projects.vercel.app",
    "http://localhost:5174", // Vite's next port when 5173 is taken
    "http://127.0.0.1:5173", // the same server by number: a different origin to Supabase
    "http://rapidcam.app", // same host, wrong scheme
    "https://rapidcam.app.example.com",
  ];

  it.each(registered)("%s can sign in, and its redirect URI is the origin plus a slash", (origin) => {
    setPageUrl(`${origin}/`);
    expect(auth.hubSignInAvailableHere()).toBe(true);
    expect(auth.redirectUri()).toBe(`${origin}/`);
  });

  it.each(unregistered)("%s cannot: Supabase would answer 400 invalid redirect_uri", (origin) => {
    setPageUrl(`${origin}/`);
    expect(auth.hubSignInAvailableHere()).toBe(false);
  });

  it("the desktop app always can: it asks for rapidcam.app's own redirect URI", () => {
    setPageUrl("app://rapidcam/");
    window.rcamDesktop = {
      platform: "win32",
      onOpenFile: () => {},
      readFile: async () => "",
      writeFile: async () => {},
    };
    try {
      expect(auth.hubSignInAvailableHere()).toBe(true);
      expect(auth.redirectUri()).toBe("https://rapidcam.app/");
    } finally {
      delete window.rcamDesktop;
    }
  });

  it("signInWithOAuth on an unregistered origin opens no window at all", async () => {
    setPageUrl("https://rapidcam-abc123-jennibs-projects.vercel.app/");
    const open = vi.spyOn(window, "open");
    await expect(auth.signInWithOAuth()).resolves.toEqual({
      ok: false,
      reason: "unregistered-origin",
    });
    expect(open).not.toHaveBeenCalled();
  });
});

describe("signInWithOAuth", () => {
  beforeEach(() => setPageUrl("https://rapidcam.app/"));

  function fakePopup() {
    const popup = {
      closed: false,
      location: { href: "" },
      close: vi.fn(() => (popup.closed = true)),
    };
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    return popup;
  }
  const answer = (search: string) => {
    const ch = new BroadcastChannel("rapidcam-oauth");
    ch.postMessage({ search });
    ch.close();
  };
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
  };

  it("a response carrying someone else's state is refused and NEVER exchanged", async () => {
    const popup = fakePopup();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const result = auth.signInWithOAuth();
    await until(() => popup.location.href.length > 0);
    answer("?code=stolen&state=not-yours");
    expect(await result).toMatchObject({ ok: false, reason: "error" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(auth.loadTokens()).toBeNull();
  });

  it("the verifier sent to the token endpoint is the one the challenge was made from", async () => {
    const popup = fakePopup();
    const fetchSpy = vi.fn(async () => tokenResponse("A1", "R1"));
    vi.stubGlobal("fetch", fetchSpy);
    const result = auth.signInWithOAuth();
    await until(() => popup.location.href.length > 0);

    const authorize = new URL(popup.location.href);
    expect(authorize.origin + authorize.pathname).toBe(
      "https://sb.example/auth/v1/oauth/authorize",
    );
    expect(authorize.searchParams.get("client_id")).toBe("client-123");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    const state = authorize.searchParams.get("state")!;

    answer(`?code=good&state=${state}`);
    expect(await result).toEqual({ ok: true });

    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sb.example/auth/v1/oauth/token");
    const body = new URLSearchParams(String(init.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("good");
    expect(body.get("redirect_uri")).toBe(authorize.searchParams.get("redirect_uri"));
    expect(await auth.pkceChallenge(body.get("code_verifier")!)).toBe(
      authorize.searchParams.get("code_challenge"),
    );
    expect(auth.loadTokens()?.refreshToken).toBe("R1");
  });

  it("Not now on the consent page is its own answer, not an error", async () => {
    const popup = fakePopup();
    vi.stubGlobal("fetch", vi.fn());
    const result = auth.signInWithOAuth();
    await until(() => popup.location.href.length > 0);
    const state = new URL(popup.location.href).searchParams.get("state");
    answer(`?error=access_denied&state=${state}`);
    expect(await result).toEqual({ ok: false, reason: "denied" });
  });
});

describe("refresh and hubFetch", () => {
  it("two callers at once make ONE refresh — the token rotates, a second would burn it", async () => {
    tokens({ expiresAt: 0 });
    const fetchSpy = vi.fn(async () => tokenResponse("A2", "R2"));
    vi.stubGlobal("fetch", fetchSpy);
    const [a, b] = await Promise.all([auth.accessToken(), auth.accessToken()]);
    expect([a, b]).toEqual(["A2", "A2"]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = new URLSearchParams(
      String((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect(body.get("refresh_token")).toBe("R1");
    // The ROTATED token is what is kept.
    expect(auth.loadTokens()?.refreshToken).toBe("R2");
  });

  it("offline is not signed out: a network failure keeps the tokens", async () => {
    tokens({ expiresAt: 0 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
    );
    expect(await auth.accessToken()).toBeNull();
    expect(auth.loadTokens()?.refreshToken).toBe("R1");
  });

  it.each([400, 401])("a REFUSED refresh (%s) does sign out (control)", async (status) => {
    tokens({ expiresAt: 0 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status })),
    );
    expect(await auth.accessToken()).toBeNull();
    expect(auth.loadTokens()).toBeNull();
  });

  // The endpoint being unwell says nothing about the grant. Signing out on a 429 or
  // a 503 signs someone out for having refreshed during a busy minute.
  it.each([429, 500, 503])(
    "a %s from the token endpoint keeps the tokens, and the NEXT refresh can still succeed",
    async (status) => {
      tokens({ expiresAt: 0 });
      const fetchSpy = vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ error: "busy" }), { status }))
        .mockResolvedValueOnce(tokenResponse("A2", "R2"));
      vi.stubGlobal("fetch", fetchSpy);
      expect(await auth.accessToken()).toBeNull();
      expect(auth.loadTokens()?.refreshToken).toBe("R1");
      expect(await auth.accessToken()).toBe("A2");
      expect(auth.loadTokens()?.refreshToken).toBe("R2");
      // The retry presents the SAME, still-live refresh token: nothing was rotated away.
      const retryBody = new URLSearchParams(
        String((fetchSpy.mock.calls[1] as unknown as [string, RequestInit])[1].body),
      );
      expect(retryBody.get("refresh_token")).toBe("R1");
    },
  );

  it("sends the bearer token without cookies, and retries ONCE after a 401", async () => {
    tokens();
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (url.endsWith("/oauth/token")) return tokenResponse("A2", "R2");
        const bearer = (init.headers as Record<string, string>).Authorization;
        return new Response(null, { status: bearer === "Bearer A2" ? 200 : 401 });
      }),
    );
    const res = await auth.hubFetch("https://hub.example/api/me");
    expect(res.status).toBe(200);
    const api = calls.filter((c) => c.url === "https://hub.example/api/me");
    expect(api.map((c) => (c.init.headers as Record<string, string>).Authorization)).toEqual([
      "Bearer A1",
      "Bearer A2",
    ]);
    expect(api.every((c) => c.init.credentials === "omit")).toBe(true);
  });
});

describe("announcing a sign-in or sign-out", () => {
  /**
   * The hub pill and the start screen's rcamhub tab redraw on this. It must fire
   * when who-is-signed-in CHANGES and not when the tokens merely rotate (about
   * hourly, invisibly): a redraw per refresh would re-ask the hub who you are and
   * re-fetch your designs for nothing.
   */
  let heard: number;
  let stop = () => {};
  const listen = () => {
    heard = 0;
    const onChange = () => heard++;
    window.addEventListener(auth.HUB_AUTH_CHANGED, onChange);
    stop = () => window.removeEventListener(auth.HUB_AUTH_CHANGED, onChange);
  };
  afterEach(() => stop());

  it("a refresh that keeps you signed in is silent", async () => {
    listen();
    tokens({ expiresAt: 0 });
    vi.stubGlobal("fetch", vi.fn(async () => tokenResponse("A2", "R2")));
    await auth.accessToken();
    expect(auth.loadTokens()?.refreshToken).toBe("R2");
    expect(heard).toBe(0);
  });

  it("a REFUSED refresh signs you out, and says so once", async () => {
    listen();
    tokens({ expiresAt: 0 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })),
    );
    await auth.accessToken();
    expect(auth.loadTokens()).toBeNull();
    expect(heard).toBe(1);
  });

  it("a 503 during a refresh neither signs you out nor redraws the hub pill", async () => {
    listen();
    tokens({ expiresAt: 0 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    await auth.accessToken();
    expect(auth.loadTokens()?.refreshToken).toBe("R1");
    expect(heard).toBe(0);
  });

  it("signing out says so; signing out when you were not signed in does not", () => {
    listen();
    tokens();
    auth.signOutOfHub();
    expect(heard).toBe(1);
    auth.signOutOfHub();
    expect(heard).toBe(1);
  });
});

describe("io/rcamhub.ts uses the token when it has one", () => {
  it("hubIdentity: bearer and no cookies with a token; the cookie without one (control)", async () => {
    const hub = await import("../src/io/rcamhub");
    const seen: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        seen.push(init);
        return new Response(JSON.stringify({ username: "jb", displayName: "J" }), { status: 200 });
      }),
    );

    tokens();
    expect(await hub.hubIdentity()).toEqual({ username: "jb", displayName: "J" });
    expect((seen[0].headers as Record<string, string>).Authorization).toBe("Bearer A1");
    expect(seen[0].credentials).toBe("omit");

    localStorage.clear();
    await hub.hubIdentity();
    expect(seen[1].credentials).toBe("include");
    expect((seen[1].headers as Record<string, string> | undefined)?.Authorization).toBeUndefined();
  });
});

describe("the cookie fallback only runs where the cookie can work", () => {
  it("rcamhub.com hosts and local dev may try it; rapidcam.app and the desktop app may not", async () => {
    const { cookieCanReachHub } = await import("../src/io/rcamhub");
    for (const h of ["app.rcamhub.com", "rcamhub.com", "localhost", "127.0.0.1"]) {
      expect(cookieCanReachHub(h), h).toBe(true);
    }
    for (const h of [
      "rapidcam.app",
      "www.rapidcam.app",
      "rapidcam",
      "evilrcamhub.com",
      "rcamhub.com.evil.example",
    ]) {
      expect(cookieCanReachHub(h), h).toBe(false);
    }
  });

  it("off rcamhub.com with no token: signed out, and NO request is made", async () => {
    const hub = await import("../src/io/rcamhub");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("location", { ...location, hostname: "rapidcam.app" });
    expect(await hub.hubIdentity()).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
