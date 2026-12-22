import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { ensureSeedData } from "./db/seed.js";
import { type OutgoingEmail, setEmailTransport } from "./lib/email.js";
import { OAUTH_STATE_COOKIE, setOAuthFetch } from "./lib/oauth.js";
import { hashPassword } from "./lib/auth.js";
import { createPersonalTenant } from "./services/workspaces.js";

interface MockGithubAccount {
  id: number;
  login: string;
  name: string | null;
  emails: Array<{ email: string; primary: boolean; verified: boolean; visibility: string | null }>;
}

describe("Sign in with GitHub OAuth (MNX-016)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  const outbox: OutgoingEmail[] = [];
  const origEnv = {
    GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
    GITHUB_REDIRECT_URI: process.env.GITHUB_REDIRECT_URI,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  let mockAccount: MockGithubAccount | null = null;

  function installGithubMock() {
    setOAuthFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url === "https://github.com/login/oauth/access_token") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { code?: string };
        if (body.code === "bad-code") {
          return new Response(JSON.stringify({ error: "bad_verification_code", error_description: "Code expired" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ access_token: "gho_test_token", token_type: "bearer" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url === "https://api.github.com/user") {
        if (!mockAccount) return new Response("Not found", { status: 404 });
        return new Response(
          JSON.stringify({
            id: mockAccount.id,
            login: mockAccount.login,
            name: mockAccount.name,
            avatar_url: "https://avatars.githubusercontent.com/u/1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url === "https://api.github.com/user/emails") {
        if (!mockAccount) return new Response("Not found", { status: 404 });
        return new Response(JSON.stringify(mockAccount.emails), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      throw new Error(`Unexpected OAuth fetch URL: ${url}`);
    });
  }

  async function startAndCallback(options?: { next?: string; code?: string; omitCookie?: boolean; ghError?: string }) {
    const startUrl = options?.next
      ? `/api/auth/oauth/github/start?next=${encodeURIComponent(options.next)}`
      : "/api/auth/oauth/github/start";
    const startRes = await app.request(startUrl);
    expect(startRes.status).toBe(302);
    const location = startRes.headers.get("Location")!;
    const parsedAuthorize = new URL(location);
    const state = parsedAuthorize.searchParams.get("state")!;
    const setCookie = startRes.headers.get("Set-Cookie") ?? "";
    const cookieMatch = setCookie.match(new RegExp(`${OAUTH_STATE_COOKIE}=([^;]+)`));
    expect(cookieMatch).toBeTruthy();

    const cbUrl = new URL("http://localhost/api/auth/oauth/github/callback");
    cbUrl.searchParams.set("state", state);
    if (options?.ghError) {
      cbUrl.searchParams.set("error", options.ghError);
    } else {
      cbUrl.searchParams.set("code", options?.code ?? "gh_auth_code_123");
    }

    const headers: Record<string, string> = {};
    if (!options?.omitCookie) {
      headers.Cookie = `${OAUTH_STATE_COOKIE}=${cookieMatch![1]}`;
    }

    const cbRes = await app.request(`${cbUrl.pathname}${cbUrl.search}`, { headers });
    return { startRes, parsedAuthorize, cbRes };
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
    setEmailTransport(async (m) => {
      outbox.push(m);
      return { sent: true, status: "captured" };
    });
  });

  beforeEach(() => {
    outbox.length = 0;
    process.env.GITHUB_CLIENT_ID = "gh_client_test_id";
    process.env.GITHUB_CLIENT_SECRET = "gh_client_test_secret";
    delete process.env.GITHUB_REDIRECT_URI;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GOOGLE_REDIRECT_URI;
    process.env.APP_ORIGIN = "http://localhost:5173";
    installGithubMock();
  });

  afterEach(() => {
    setOAuthFetch(null);
  });

  afterAll(async () => {
    setEmailTransport(null);
    setOAuthFetch(null);
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await db.close();
  });

  it("reports provider availability based on env config and returns 503 when unconfigured", async () => {
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;

    const providersOff = await app.request("/api/auth/providers");
    expect(providersOff.status).toBe(200);
    expect(await providersOff.json()).toEqual({ github: false, google: false, turnstileSiteKey: null });

    const startOff = await app.request("/api/auth/oauth/github/start");
    expect(startOff.status).toBe(503);

    process.env.GITHUB_CLIENT_ID = "gh_client_test_id";
    process.env.GITHUB_CLIENT_SECRET = "gh_client_test_secret";

    const providersOn = await app.request("/api/auth/providers");
    expect(providersOn.status).toBe(200);
    expect(await providersOn.json()).toEqual({ github: true, google: false, turnstileSiteKey: null });
  });

  it("creates a verified personal tenant for a new GitHub user and exchanges one-time code for a session", async () => {
    mockAccount = {
      id: 10001,
      login: "octodev",
      name: "Octo Dev",
      emails: [
        { email: "unverified@example.com", primary: false, verified: false, visibility: null },
        { email: "Octo.Dev@Example.com", primary: true, verified: true, visibility: "public" },
      ],
    };

    const { parsedAuthorize, cbRes } = await startAndCallback();
    expect(parsedAuthorize.origin + parsedAuthorize.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(parsedAuthorize.searchParams.get("scope")).toBe("read:user user:email");
    expect(parsedAuthorize.searchParams.get("redirect_uri")).toBe(
      "http://localhost:5173/api/auth/oauth/github/callback",
    );

    expect(cbRes.status).toBe(302);
    const redirectUrl = new URL(cbRes.headers.get("Location")!);
    expect(redirectUrl.origin).toBe("http://localhost:5173");
    expect(redirectUrl.pathname).toBe("/auth");
    const oauthCode = redirectUrl.searchParams.get("oauth_code");
    expect(oauthCode).toBeTruthy();

    // Exchange one-time code for session token
    const exRes = await app.request("/api/auth/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: oauthCode }),
    });
    expect(exRes.status).toBe(200);
    const exData = (await exRes.json()) as { token: string; principal: { userId: string; email: string; name: string } };
    expect(exData.principal.email).toBe("octo.dev@example.com");
    expect(exData.principal.name).toBe("Octo Dev");

    // Replaying the same exchange code must fail
    const replay = await app.request("/api/auth/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: oauthCode }),
    });
    expect(replay.status).toBe(401);

    // Session token works for /api/me and user is marked verified
    const meRes = await app.request("/api/me", {
      headers: { Authorization: `Bearer ${exData.token}` },
    });
    expect(meRes.status).toBe(200);

    const userRow = await db.query<{ email_verified_at: string | null }>(
      `SELECT email_verified_at FROM users WHERE id = $1`,
      [exData.principal.userId],
    );
    expect(userRow.rows[0]?.email_verified_at).toBeTruthy();

    // Welcome email was sent once
    expect(outbox.filter((m) => m.to === "octo.dev@example.com")).toHaveLength(1);

    // Returning login with the same GitHub ID (even if primary email changed) signs into the same user
    mockAccount = {
      id: 10001,
      login: "octodev",
      name: "Octo Dev",
      emails: [{ email: "octo.new@example.com", primary: true, verified: true, visibility: "public" }],
    };
    const second = await startAndCallback();
    const secondCode = new URL(second.cbRes.headers.get("Location")!).searchParams.get("oauth_code")!;
    const ex2 = await app.request("/api/auth/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: secondCode }),
    });
    const ex2Data = (await ex2.json()) as { principal: { userId: string } };
    expect(ex2Data.principal.userId).toBe(exData.principal.userId);
    expect(outbox.filter((m) => m.to === "octo.dev@example.com")).toHaveLength(1);
  });

  it("links GitHub OAuth to an existing verified account by verified email", async () => {
    const { userId: existingUserId, orgId: existingOrgId } = await createPersonalTenant(db, {
      name: "Existing Dev",
      email: "existing.dev@example.com",
      passwordHash: hashPassword("violet-otter-42"),
      emailVerified: true,
    });

    mockAccount = {
      id: 20002,
      login: "existingdev",
      name: "Existing Dev GH",
      emails: [{ email: "existing.dev@example.com", primary: true, verified: true, visibility: "public" }],
    };

    const { cbRes } = await startAndCallback();
    const oauthCode = new URL(cbRes.headers.get("Location")!).searchParams.get("oauth_code")!;
    const exRes = await app.request("/api/auth/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: oauthCode }),
    });
    expect(exRes.status).toBe(200);
    const data = (await exRes.json()) as { principal: { userId: string; orgId: string } };
    expect(data.principal.userId).toBe(existingUserId);
    expect(data.principal.orgId).toBe(existingOrgId);

    // oauth_accounts row created for existing user
    const link = await db.query<{ user_id: string }>(
      `SELECT user_id FROM oauth_accounts WHERE provider = 'github' AND provider_account_id = '20002'`,
    );
    expect(link.rows[0]?.user_id).toBe(existingUserId);
  });

  it("verifies an unverified existing account and invalidates its squatted password", async () => {
    const { userId } = await createPersonalTenant(db, {
      name: "Squatted User",
      email: "squatted@example.com",
      passwordHash: hashPassword("squatter-pass-99"),
      emailVerified: false,
    });

    mockAccount = {
      id: 30003,
      login: "realowner",
      name: "Real Owner",
      emails: [{ email: "squatted@example.com", primary: true, verified: true, visibility: "public" }],
    };

    const { cbRes } = await startAndCallback();
    const oauthCode = new URL(cbRes.headers.get("Location")!).searchParams.get("oauth_code")!;
    const exRes = await app.request("/api/auth/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: oauthCode }),
    });
    expect(exRes.status).toBe(200);
    const data = (await exRes.json()) as { principal: { userId: string } };
    expect(data.principal.userId).toBe(userId);

    // Old squatter password must no longer work
    const pwLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "squatted@example.com", password: "squatter-pass-99" }),
    });
    expect(pwLogin.status).toBe(401);
  });

  it("rejects GitHub accounts without any verified email", async () => {
    mockAccount = {
      id: 40004,
      login: "noverified",
      name: "No Verified",
      emails: [{ email: "unverified@example.com", primary: true, verified: false, visibility: "public" }],
    };

    const { cbRes } = await startAndCallback();
    expect(cbRes.status).toBe(302);
    const redirectUrl = new URL(cbRes.headers.get("Location")!);
    expect(redirectUrl.searchParams.get("oauth_code")).toBeNull();
    expect(redirectUrl.searchParams.get("oauth_error")).toMatch(/verified email/i);

    const userRes = await db.query(`SELECT id FROM users WHERE lower(email) = 'unverified@example.com'`);
    expect(userRes.rows).toHaveLength(0);
  });

  it("enforces CSRF state cookie, prevents open redirects, and preserves safe invite paths", async () => {
    mockAccount = {
      id: 50005,
      login: "safedev",
      name: "Safe Dev",
      emails: [{ email: "safe.dev@example.com", primary: true, verified: true, visibility: "public" }],
    };

    // Missing CSRF cookie -> rejected
    const noCookie = await startAndCallback({ omitCookie: true });
    expect(noCookie.cbRes.status).toBe(302);
    const noCookieUrl = new URL(noCookie.cbRes.headers.get("Location")!);
    expect(noCookieUrl.searchParams.get("oauth_error")).toMatch(/expired or invalid/i);

    // Open redirect attempt -> sanitized to /auth on app origin
    const evilNext = await startAndCallback({ next: "https://evil.example/phish" });
    const evilUrl = new URL(evilNext.cbRes.headers.get("Location")!);
    expect(evilUrl.origin).toBe("http://localhost:5173");
    expect(evilUrl.pathname).toBe("/auth");

    // Safe relative invite path -> preserved
    const inviteNext = await startAndCallback({ next: "/invite/inv_abc123" });
    const inviteUrl = new URL(inviteNext.cbRes.headers.get("Location")!);
    expect(inviteUrl.origin).toBe("http://localhost:5173");
    expect(inviteUrl.pathname).toBe("/invite/inv_abc123");
    expect(inviteUrl.searchParams.get("oauth_code")).toBeTruthy();

    // GitHub user cancellation -> friendly error
    const canceled = await startAndCallback({ ghError: "access_denied" });
    const cancelUrl = new URL(canceled.cbRes.headers.get("Location")!);
    expect(cancelUrl.searchParams.get("oauth_error")).toMatch(/canceled/i);
  });

  it("blocks reserved admin emails from public GitHub OAuth signup", async () => {
    await db.query(`INSERT INTO instance_admins (email) VALUES ('reserved.admin@example.com') ON CONFLICT DO NOTHING`);

    mockAccount = {
      id: 60006,
      login: "reservedadmin",
      name: "Reserved Admin",
      emails: [{ email: "reserved.admin@example.com", primary: true, verified: true, visibility: "public" }],
    };

    const { cbRes } = await startAndCallback();
    const redirectUrl = new URL(cbRes.headers.get("Location")!);
    expect(redirectUrl.searchParams.get("oauth_code")).toBeNull();
    expect(redirectUrl.searchParams.get("oauth_error")).toMatch(/reserved/i);
  });
});

interface MockGoogleAccount {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string | null;
  picture?: string | null;
}

describe("Sign in with Google OAuth / OIDC (MNX-070)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  const outbox: OutgoingEmail[] = [];
  const origEnv = {
    GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  let mockAccount: MockGoogleAccount | null = null;
  let lastTokenParams: URLSearchParams | null = null;

  function installGoogleMock() {
    setOAuthFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url === "https://oauth2.googleapis.com/token") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        lastTokenParams = params;
        if (params.get("code") === "bad-code") {
          return new Response(
            JSON.stringify({ error: "invalid_grant", error_description: "Malformed auth code." }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({ access_token: "ya29.google_test_token", token_type: "Bearer" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        if (!mockAccount) return new Response("Not found", { status: 404 });
        return new Response(JSON.stringify(mockAccount), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      throw new Error(`Unexpected Google OAuth fetch URL: ${url}`);
    });
  }

  async function startAndCallback(options?: {
    next?: string;
    code?: string;
    omitCookie?: boolean;
    googleError?: string;
    useShortCallbackAlias?: boolean;
  }) {
    const startUrl = options?.next
      ? `/api/auth/oauth/google/start?next=${encodeURIComponent(options.next)}`
      : "/api/auth/oauth/google/start";
    const startRes = await app.request(startUrl);
    expect(startRes.status).toBe(302);
    const location = startRes.headers.get("Location")!;
    const parsedAuthorize = new URL(location);
    const state = parsedAuthorize.searchParams.get("state")!;
    const setCookie = startRes.headers.get("Set-Cookie") ?? "";
    const cookieMatch = setCookie.match(new RegExp(`${OAUTH_STATE_COOKIE}=([^;]+)`));
    expect(cookieMatch).toBeTruthy();

    const cbBase = options?.useShortCallbackAlias
      ? "http://localhost/auth/google/callback"
      : "http://localhost/api/auth/oauth/google/callback";
    const cbUrl = new URL(cbBase);
    cbUrl.searchParams.set("state", state);
    if (options?.googleError) {
      cbUrl.searchParams.set("error", options.googleError);
    } else {
      cbUrl.searchParams.set("code", options?.code ?? "google_auth_code_123");
    }

    const headers: Record<string, string> = {};
    if (!options?.omitCookie) {
      headers.Cookie = `${OAUTH_STATE_COOKIE}=${cookieMatch![1]}`;
    }

    let cbRes = await app.request(`${cbUrl.pathname}${cbUrl.search}`, { headers });
    if (options?.useShortCallbackAlias) {
      expect(cbRes.status).toBe(302);
      const aliasTarget = cbRes.headers.get("Location")!;
      expect(aliasTarget.startsWith("/api/auth/oauth/google/callback?")).toBe(true);
      cbRes = await app.request(aliasTarget, { headers });
    }
    return { startRes, parsedAuthorize, cbRes };
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
    setEmailTransport(async (m) => {
      outbox.push(m);
      return { sent: true, status: "captured" };
    });
  });

  beforeEach(() => {
    outbox.length = 0;
    lastTokenParams = null;
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;
    process.env.GOOGLE_CLIENT_ID = "google_client_test_id.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "google_client_test_secret";
    delete process.env.GOOGLE_REDIRECT_URI;
    process.env.APP_ORIGIN = "http://localhost:5173";
    installGoogleMock();
  });

  afterEach(() => {
    setOAuthFetch(null);
  });

  afterAll(async () => {
    setEmailTransport(null);
    setOAuthFetch(null);
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await db.close();
  });

  it("reports Google provider availability based on env config and returns 503 when unconfigured", async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;

    const providersOff = await app.request("/api/auth/providers");
    expect(providersOff.status).toBe(200);
    expect(await providersOff.json()).toEqual({ github: false, google: false, turnstileSiteKey: null });

    const startOff = await app.request("/api/auth/oauth/google/start");
    expect(startOff.status).toBe(503);

    process.env.GOOGLE_CLIENT_ID = "google_client_test_id.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "google_client_test_secret";

    const providersOn = await app.request("/api/auth/providers");
    expect(providersOn.status).toBe(200);
    expect(await providersOn.json()).toEqual({ github: false, google: true, turnstileSiteKey: null });
  });

  it("creates a verified personal tenant for a new Google user with PKCE S256 and exchanges code for a session", async () => {
    mockAccount = {
      sub: "google-sub-10001",
      email: "Ada.Lovelace@Example.com",
      email_verified: true,
      name: "Ada Lovelace",
      picture: "https://lh3.googleusercontent.com/a/ada",
    };

    const { parsedAuthorize, cbRes } = await startAndCallback();
    expect(parsedAuthorize.origin + parsedAuthorize.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(parsedAuthorize.searchParams.get("scope")).toBe("openid email profile");
    expect(parsedAuthorize.searchParams.get("response_type")).toBe("code");
    expect(parsedAuthorize.searchParams.get("code_challenge_method")).toBe("S256");
    const codeChallenge = parsedAuthorize.searchParams.get("code_challenge");
    expect(codeChallenge).toBeTruthy();

    // Verify PKCE code_verifier was sent to Google's token endpoint and hashes to code_challenge
    expect(lastTokenParams).not.toBeNull();
    const sentVerifier = lastTokenParams!.get("code_verifier");
    expect(sentVerifier).toBeTruthy();
    const expectedChallenge = createHash("sha256").update(sentVerifier!).digest("base64url");
    expect(expectedChallenge).toBe(codeChallenge);

    expect(cbRes.status).toBe(302);
    const redirectUrl = new URL(cbRes.headers.get("Location")!);
    expect(redirectUrl.origin).toBe("http://localhost:5173");
    expect(redirectUrl.pathname).toBe("/auth");
    const oauthCode = redirectUrl.searchParams.get("oauth_code");
    expect(oauthCode).toBeTruthy();

    const exRes = await app.request("/api/auth/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: oauthCode }),
    });
    expect(exRes.status).toBe(200);
    const exData = (await exRes.json()) as {
      token: string;
      principal: { userId: string; email: string; name: string; orgId: string };
    };
    expect(exData.principal.email).toBe("ada.lovelace@example.com");
    expect(exData.principal.name).toBe("Ada Lovelace");

    // User has email_verified_at set and personal org/workspace/team/project provisioned
    const userRow = await db.query<{ email_verified_at: string | null }>(
      `SELECT email_verified_at FROM users WHERE id = $1`,
      [exData.principal.userId],
    );
    expect(userRow.rows[0]?.email_verified_at).toBeTruthy();

    const workspacesRes = await db.query(
      `SELECT id FROM workspaces WHERE org_id = $1`,
      [exData.principal.orgId],
    );
    expect(workspacesRes.rows.length).toBeGreaterThanOrEqual(1);

    // Welcome email sent once
    expect(outbox.filter((m) => m.to === "ada.lovelace@example.com")).toHaveLength(1);

    // Returning login with same Google sub signs into the same user
    const second = await startAndCallback();
    const secondCode = new URL(second.cbRes.headers.get("Location")!).searchParams.get("oauth_code")!;
    const ex2 = await app.request("/api/auth/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: secondCode }),
    });
    const ex2Data = (await ex2.json()) as { principal: { userId: string } };
    expect(ex2Data.principal.userId).toBe(exData.principal.userId);
  });

  it("links Google OAuth to an existing account by verified email", async () => {
    const { userId: existingUserId, orgId: existingOrgId } = await createPersonalTenant(db, {
      name: "Existing Google User",
      email: "existing.google@example.com",
      passwordHash: hashPassword("amber-falcon-99"),
      emailVerified: true,
    });

    mockAccount = {
      sub: "google-sub-20002",
      email: "existing.google@example.com",
      email_verified: true,
      name: "Existing Google User",
    };

    const { cbRes } = await startAndCallback();
    const oauthCode = new URL(cbRes.headers.get("Location")!).searchParams.get("oauth_code")!;
    const exRes = await app.request("/api/auth/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: oauthCode }),
    });
    expect(exRes.status).toBe(200);
    const data = (await exRes.json()) as { principal: { userId: string; orgId: string } };
    expect(data.principal.userId).toBe(existingUserId);
    expect(data.principal.orgId).toBe(existingOrgId);

    const link = await db.query<{ user_id: string }>(
      `SELECT user_id FROM oauth_accounts WHERE provider = 'google' AND provider_account_id = 'google-sub-20002'`,
    );
    expect(link.rows[0]?.user_id).toBe(existingUserId);
  });

  it("refuses Google sign-in when email_verified is false and does not create or link an account", async () => {
    const { userId: existingUserId } = await createPersonalTenant(db, {
      name: "Victim User",
      email: "victim@example.com",
      passwordHash: hashPassword("cobalt-lynx-77"),
      emailVerified: true,
    });

    // 1. Existing email with email_verified: false -> must NOT link
    mockAccount = {
      sub: "google-sub-unverified-1",
      email: "victim@example.com",
      email_verified: false,
      name: "Unverified Attacker",
    };
    const existingAttempt = await startAndCallback();
    const existingRedirect = new URL(existingAttempt.cbRes.headers.get("Location")!);
    expect(existingRedirect.searchParams.get("oauth_code")).toBeNull();
    expect(existingRedirect.searchParams.get("oauth_error")).toMatch(/verified email/i);

    const linkRes = await db.query(
      `SELECT id FROM oauth_accounts WHERE provider = 'google' AND user_id = $1`,
      [existingUserId],
    );
    expect(linkRes.rows).toHaveLength(0);

    // 2. New email with email_verified omitted -> must NOT create user
    mockAccount = {
      sub: "google-sub-unverified-2",
      email: "brandnew.unverified@example.com",
      name: "No Verified Flag",
    };
    const newAttempt = await startAndCallback();
    const newRedirect = new URL(newAttempt.cbRes.headers.get("Location")!);
    expect(newRedirect.searchParams.get("oauth_code")).toBeNull();
    expect(newRedirect.searchParams.get("oauth_error")).toMatch(/verified email/i);

    const userRes = await db.query(
      `SELECT id FROM users WHERE lower(email) = 'brandnew.unverified@example.com'`,
    );
    expect(userRes.rows).toHaveLength(0);
  });

  it("supports /auth/google/callback alias with GOOGLE_REDIRECT_URI and handles cancellation", async () => {
    process.env.GOOGLE_REDIRECT_URI = "https://memonix.dev/auth/google/callback";
    mockAccount = {
      sub: "google-sub-alias-30003",
      email: "alias.user@example.com",
      email_verified: true,
      name: "Alias User",
    };

    const { parsedAuthorize, cbRes } = await startAndCallback({ useShortCallbackAlias: true });
    expect(parsedAuthorize.searchParams.get("redirect_uri")).toBe(
      "https://memonix.dev/auth/google/callback",
    );
    expect(lastTokenParams?.get("redirect_uri")).toBe("https://memonix.dev/auth/google/callback");
    const redirectUrl = new URL(cbRes.headers.get("Location")!);
    expect(redirectUrl.searchParams.get("oauth_code")).toBeTruthy();

    // User cancellation
    const canceled = await startAndCallback({ googleError: "access_denied" });
    const cancelUrl = new URL(canceled.cbRes.headers.get("Location")!);
    expect(cancelUrl.searchParams.get("oauth_error")).toMatch(/canceled/i);
  });
});
