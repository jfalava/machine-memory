import { readFile } from "node:fs/promises";

import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import * as Schema from "effect/Schema";
import { build } from "esbuild";
import { Miniflare, Response as MiniflareResponse } from "miniflare";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { routerTable } from "../../iac/src/routes";
import {
  claimDeviceApproval,
  finishDeviceApproval,
  readDeviceActivation,
  readDevicePoll,
  rejectDeviceLogin,
  storeDeviceLogin,
} from "../src/auth/device-store";
import { AuthRequestSchema } from "../src/auth/oauth-utils";

// Miniflare types a JSON binding as mutable, and the route table is read-only.
const decodeJson = Schema.decodeUnknownSync(Schema.MutableJson);
const decodeRegistration = Schema.decodeUnknownSync(
  Schema.Struct({ client_id: Schema.String }),
);
const decodeSession = Schema.decodeUnknownSync(
  Schema.Struct({ user_code: Schema.String, device_code: Schema.String }),
);
const decodeEncodedState = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ oauthReqInfo: AuthRequestSchema })),
);
const decodeAuthorizationCode = Schema.decodeUnknownSync(
  Schema.Struct({ code: Schema.String }),
);
const decodeTokens = Schema.decodeUnknownSync(
  Schema.Struct({
    access_token: Schema.String,
    refresh_token: Schema.String,
    scope: Schema.String,
  }),
);
const decodeTokenPair = Schema.decodeUnknownSync(
  Schema.Struct({ access_token: Schema.String, refresh_token: Schema.String }),
);
const decodeRefreshedToken = Schema.decodeUnknownSync(
  Schema.Struct({ access_token: Schema.String, scope: Schema.String }),
);

const ORIGIN = "https://memory.test";
const REDIRECT = "http://127.0.0.1:43123/callback";
const VERIFIER = "a-verifier-kept-only-on-the-headless-machine-12345";
let mf: Miniflare;
let db: D1Database;
let githubUserId = 42;
let challenge: string;
const outbound: string[] = [];
const productCalls: string[] = [];

async function bundle(entry: string) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    conditions: ["workerd", "worker", "browser"],
    mainFields: ["module", "main"],
    external: ["cloudflare:*", "node:*"],
    target: "es2022",
  });
  const [output] = result.outputFiles;
  if (output === undefined) {
    throw new Error("esbuild produced no worker bundle");
  }
  return output.text;
}

beforeAll(async () => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER)),
  );
  // Uint8Array.prototype.toBase64 is missing from the Node used in CI.
  challenge = btoa(String.fromCodePoint(...digest))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
  const [router, oauth] = await Promise.all([
    bundle("@jfalava/router/worker"),
    bundle("test/fixtures/oauth-worker.ts"),
  ]);
  mf = new Miniflare({
    host: "127.0.0.1",
    workers: [
      {
        config: {
          name: "router",
          manifest: {
            mainModule: "router.mjs",
            modules: { "router.mjs": { type: "esm", contents: router } },
          },
          compatibilityDate: "2026-07-30",
          env: {
            ROUTER: { type: "json", value: decodeJson(routerTable) },
            ROUTER_BLOCKLIST: { type: "kv", id: "ROUTER_BLOCKLIST" },
            MCP: { type: "worker", worker: "mcp" },
            API: {
              type: "fetcher",
              handler: async () =>
                new MiniflareResponse("Unexpected API call", { status: 500 }),
            },
          },
        },
      },
      {
        config: {
          name: "mcp",
          manifest: {
            mainModule: "oauth.mjs",
            modules: { "oauth.mjs": { type: "esm", contents: oauth } },
          },
          compatibilityDate: "2026-07-30",
          compatibilityFlags: ["nodejs_compat"],
          env: {
            OAUTH_KV: { type: "kv", id: "OAUTH_KV" },
            OAUTH_DEVICES: { type: "d1", id: "OAUTH_DEVICES" },
            apiToken: { type: "text", value: "test-only" },
            MACHINE_MEMORY_GITHUB_CLIENT_ID: {
              type: "text",
              value: "test-client",
            },
            MACHINE_MEMORY_GITHUB_CLIENT_SECRET: {
              type: "text",
              value: "test-secret",
            },
            MACHINE_MEMORY_GITHUB_ALLOWED_USER_ID: {
              type: "text",
              value: "42",
            },
            MACHINE_MEMORY_COOKIE_ENCRYPTION_KEY: {
              type: "text",
              value: "test-cookie-signing-key",
            },
            api: {
              type: "fetcher",
              handler: async (request) => {
                const path = new URL(request.url).pathname;
                productCalls.push(path);
                if (path === "/product/delete") {
                  return MiniflareResponse.json({
                    ok: true,
                    result: {
                      deleted_from: "o/r",
                      id: 7,
                      deleted: true,
                      existed: true,
                    },
                  });
                }
                if (path === "/product/list-repositories") {
                  return MiniflareResponse.json({
                    ok: true,
                    result: {
                      repositories: [],
                      count: 0,
                      total_count: 0,
                      offset: 0,
                      limit: 100,
                      has_more: false,
                    },
                  });
                }
                return new MiniflareResponse("Unexpected API call", {
                  status: 500,
                });
              },
            },
          },
        },
        dev: {
          outboundService: {
            type: "fetcher",
            handler: async (request) => {
              outbound.push(request.url);
              if (
                request.url === "https://github.com/login/oauth/access_token"
              ) {
                return new MiniflareResponse("access_token=github-test-token", {
                  headers: {
                    "content-type": "application/x-www-form-urlencoded",
                  },
                });
              }
              if (request.url === "https://api.github.com/user") {
                return MiniflareResponse.json({
                  id: githubUserId,
                  login: "test-user",
                  name: "Test",
                  email: "test@example.com",
                });
              }
              throw new Error(`Unexpected outbound fetch: ${request.url}`);
            },
          },
        },
      },
    ],
  });
  // SAFETY: Miniflare's D1 binding is the runtime D1Database; only its bundled
  // type declarations differ from @cloudflare/workers-types.
  db = await mf.getD1Database("OAUTH_DEVICES", "mcp");
  const migration = await readFile(
    "../iac/oauth-migrations/0001_device_sessions.sql",
    "utf8",
  );
  await db.batch(
    migration
      .split(";")
      .map((sql) => sql.trim())
      .filter(Boolean)
      .map((sql) => db.prepare(sql)),
  );
}, 30_000);

afterAll(async () => {
  await mf?.dispose();
});
beforeEach(async () => {
  githubUserId = 42;
  outbound.length = 0;
  productCalls.length = 0;
  vi.restoreAllMocks();
  await db.prepare("DELETE FROM device_sessions").run();
});

async function request(
  path: string,
  body?: Record<string, string>,
  cookie?: string,
) {
  const headers = new Headers();
  if (cookie) {
    headers.set("Cookie", cookie);
  }
  if (body) {
    headers.set("content-type", "application/x-www-form-urlencoded");
  }
  return mf.dispatchFetch(`${ORIGIN}${path}`, {
    method: body ? "POST" : "GET",
    headers,
    body: body ? new URLSearchParams(body).toString() : undefined,
    redirect: "manual",
  });
}

async function register() {
  const response = await mf.dispatchFetch(`${ORIGIN}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Headless integration test",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(response.status).toBe(201);
  return decodeRegistration(await response.json()).client_id;
}

async function start(overrides: Record<string, string> = {}) {
  const clientId = await register();
  const response = await request("/device/start", {
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
    ...overrides,
  });
  return { clientId, response };
}

type Session = { user_code: string; device_code: string; clientId: string };
async function session(scope?: string): Promise<Session> {
  const { clientId, response } = await start(scope ? { scope } : {});
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = decodeSession(await response.json());
  return { ...body, clientId };
}

function hidden(html: string, name: string): string {
  const value = html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];
  if (value === undefined) {
    throw new Error(`missing ${name} in ${html}`);
  }
  return value;
}

async function consent(login: Session, mutate?: (auth: AuthRequest) => void) {
  const page = await request("/activate");
  const form = await page.text();
  const activation = await request(
    "/activate",
    {
      user_code: login.user_code.toLowerCase(),
      csrf_token: hidden(form, "csrf_token"),
    },
    page.headers.get("set-cookie")!,
  );
  expect(activation.status).toBe(200);
  const html = await activation.text();
  const oauthReqInfo: AuthRequest = decodeEncodedState(
    atob(hidden(html, "state")),
  ).oauthReqInfo;
  mutate?.(oauthReqInfo);
  const approval = await request(
    "/authorize",
    {
      state: btoa(JSON.stringify({ oauthReqInfo })),
      csrf_token: hidden(html, "csrf_token"),
    },
    activation.headers.get("set-cookie")!,
  );
  expect(approval.status).toBe(302);
  expect(approval.headers.getSetCookie()).toHaveLength(2);
  const upstream = new URL(approval.headers.get("location")!);
  const cookie = approval.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  return { state: upstream.searchParams.get("state")!, cookie };
}

async function callback(
  approval: Awaited<ReturnType<typeof consent>>,
  denied = false,
) {
  return request(
    `/callback?state=${approval.state}&${denied ? "error=access_denied" : "code=github-code"}`,
    undefined,
    approval.cookie,
  );
}

async function poll(login: Session) {
  return request("/device/poll", {
    client_id: login.clientId,
    device_code: login.device_code,
  });
}

async function issueToken(scope: string) {
  const login = await session(scope);
  expect((await callback(await consent(login))).status).toBe(200);
  await db.prepare("UPDATE device_sessions SET next_poll_at = 0").run();
  const { code } = decodeAuthorizationCode(await (await poll(login)).json());
  const response = await request("/token", {
    grant_type: "authorization_code",
    client_id: login.clientId,
    code,
    redirect_uri: REDIRECT,
    code_verifier: VERIFIER,
    resource: `${ORIGIN}/mcp`,
  });
  expect(response.status).toBe(200);
  const tokens = decodeTokens(await response.json());
  return { ...tokens, clientId: login.clientId };
}

async function callTool(token: string, name: string) {
  const response = await mf.dispatchFetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name,
        arguments: name === "memory_delete" ? { repository: "o/r", id: 7 } : {},
      },
    }),
  });
  expect(response.status).toBe(200);
  return response.text();
}

describe("headless login through the public router and real OAuth provider", () => {
  test("discovery identifies the public MCP resource on each router origin", async () => {
    for (const origin of [ORIGIN, "https://other-memory.test"]) {
      const response = await mf.dispatchFetch(
        `${origin}/.well-known/oauth-protected-resource/mcp`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: ["mcp:read", "mcp:write"],
        resource_name: "Machine Memory MCP",
      });
    }
  });

  test("tokens cannot be used or refreshed on another router origin", async () => {
    const tokens = await issueToken("mcp:read");
    const otherOrigin = "https://other-memory.test";
    const denied = await mf.dispatchFetch(`${otherOrigin}/mcp`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    expect(denied.status).toBe(401);
    expect(productCalls).toEqual([]);
    const refresh = await mf.dispatchFetch(`${otherOrigin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: tokens.clientId,
        refresh_token: tokens.refresh_token,
        resource: `${otherOrigin}/mcp`,
      }).toString(),
    });
    expect(refresh.status).toBe(400);
    expect(await refresh.json()).toMatchObject({ error: "invalid_grant" });
    expect(
      await callTool(tokens.access_token, "list_repositories"),
    ).not.toContain('"isError":true');
    expect(productCalls).toEqual(["/product/list-repositories"]);
  });

  test("read-only access tokens deny delete before the API call but allow reads", async () => {
    const tokens = await issueToken("mcp:read");
    expect(tokens.scope).toBe("mcp:read");
    const denied = await callTool(tokens.access_token, "memory_delete");
    expect(denied).toContain('"isError":true');
    expect(denied).toContain("mcp:write required");
    expect(productCalls).toEqual([]);
    expect(
      await callTool(tokens.access_token, "list_repositories"),
    ).not.toContain('"isError":true');
    expect(productCalls).toEqual(["/product/list-repositories"]);
  });

  test("write succeeds, but a refreshed/downscoped token cannot inherit grant writes", async () => {
    const tokens = await issueToken("mcp:read mcp:write");
    const written = await callTool(tokens.access_token, "memory_delete");
    expect(written).not.toContain('"isError":true');
    expect(written).toContain("deleted_from");
    expect(productCalls).toEqual(["/product/delete"]);
    const refreshed = await request("/token", {
      grant_type: "refresh_token",
      client_id: tokens.clientId,
      refresh_token: tokens.refresh_token,
      scope: "mcp:read",
      resource: `${ORIGIN}/mcp`,
    });
    expect(refreshed.status).toBe(200);
    const readOnly = decodeRefreshedToken(await refreshed.json());
    expect(readOnly.scope).toBe("mcp:read");
    productCalls.length = 0;
    const denied = await callTool(readOnly.access_token, "memory_delete");
    expect(denied).toContain('"isError":true');
    expect(denied).toContain("mcp:write required");
    expect(productCalls).toEqual([]);
    expect(
      await callTool(readOnly.access_token, "list_repositories"),
    ).not.toContain('"isError":true');
    expect(productCalls).toEqual(["/product/list-repositories"]);
  });

  test("approves without loopback, retrieves once, exchanges with PKCE, and authenticates MCP", async () => {
    const login = await session();
    const stored = JSON.stringify(
      (await db.prepare("SELECT * FROM device_sessions").all()).results,
    );
    expect(stored).not.toContain(login.user_code.replace("-", ""));
    expect(stored).not.toContain(login.device_code);
    expect(await (await poll(login)).json()).toEqual({
      error: "authorization_pending",
    });
    const approved = await callback(await consent(login));
    expect(approved.status).toBe(200);
    expect(approved.headers.get("location")).toBeNull();
    expect(await approved.text()).toContain("Approved");
    expect(outbound).toEqual([
      "https://github.com/login/oauth/access_token",
      "https://api.github.com/user",
    ]);
    // Advance only the rate-limit deadline, not session expiry.
    await db.prepare("UPDATE device_sessions SET next_poll_at = 0").run();
    const response = await poll(login);
    expect(response.status).toBe(200);
    const { code } = decodeAuthorizationCode(await response.json());
    expect(code).toBeTruthy();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await (await poll(login)).json()).toEqual({
      error: "expired_token",
    });
    const tokenBody = {
      grant_type: "authorization_code",
      client_id: login.clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
      resource: `${ORIGIN}/mcp`,
    };
    const wrong = await request("/token", {
      ...tokenBody,
      code_verifier: "wrong-verifier",
    });
    expect(wrong.status).toBe(400);
    const tokenResponse = await request("/token", tokenBody);
    expect(tokenResponse.status).toBe(200);
    const tokens = decodeTokenPair(await tokenResponse.json());
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();
    const initialized = await mf.dispatchFetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "headless-test", version: "1" },
        },
      }),
    });
    expect(initialized.status).toBe(200);
    expect(await initialized.text()).toContain("protocolVersion");
    // Replaying an authorization code revokes the provider grant, so test
    // replay only after demonstrating that its token can authenticate MCP.
    expect((await request("/token", tokenBody)).status).toBe(400);
  });

  test.each<Record<string, string>>([
    { code_challenge: "short" },
    { code_challenge_method: "plain" },
    { redirect_uri: "https://unregistered.example/callback" },
    { scope: "admin" },
  ])(
    "rejects invalid start parameters %j without storing a session",
    async (input) => {
      const { response } = await start(input);
      expect(response.status).toBe(400);
      expect(
        await db
          .prepare("SELECT count(*) AS count FROM device_sessions")
          .first("count"),
      ).toBe(0);
    },
  );

  test("activation requires CSRF protection", async () => {
    const login = await session();
    expect(
      (await request("/activate", { user_code: login.user_code })).status,
    ).toBe(403);
  });

  test("persistence failure never reports approval or leaves polling pending", async () => {
    const login = await session();
    const approval = await consent(login);
    await db
      .prepare(`CREATE TRIGGER fail_approval BEFORE UPDATE OF status ON device_sessions
      WHEN NEW.status = 'approved' BEGIN SELECT RAISE(FAIL, 'injected write failure'); END`)
      .run();
    try {
      const response = await callback(approval);
      expect(response.status).toBe(500);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).not.toContain("Approved");
      expect(await (await poll(login)).json()).toEqual({
        error: "server_error",
      });
    } finally {
      await db.prepare("DROP TRIGGER fail_approval").run();
    }
  });

  test.each(["github", "allowlist"])(
    "propagates %s denial to polling",
    async (reason) => {
      const login = await session();
      const approval = await consent(login);
      if (reason === "allowlist") {
        githubUserId = 43;
      }
      expect((await callback(approval, reason === "github")).status).toBe(403);
      expect(await (await poll(login)).json()).toEqual({
        error: "access_denied",
      });
    },
  );

  test.each(["expired", "used", "scope", "pkce", "resource"])(
    "fails closed for %s device approval",
    async (reason) => {
      const login = await session();
      const approval = await consent(login, (auth) => {
        if (reason === "scope") {
          auth.scope = ["mcp:read"];
        }
        if (reason === "pkce") {
          auth.codeChallenge = "x".repeat(43);
        }
        if (reason === "resource") {
          auth.resource = "https://other.example/mcp";
        }
      });
      if (reason === "expired") {
        await db.prepare("UPDATE device_sessions SET expires_at = 0").run();
      }
      if (reason === "used") {
        await db
          .prepare("UPDATE device_sessions SET status = 'approving'")
          .run();
      }
      const response = await callback(approval);
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(
        await db
          .prepare("SELECT authorization_code FROM device_sessions")
          .first("authorization_code"),
      ).toBeNull();
    },
  );
});

describe("atomic D1 device state", () => {
  const auth: AuthRequest = {
    responseType: "code",
    clientId: "client-a",
    redirectUri: REDIRECT,
    scope: ["mcp:read"],
    state: "device:test-session",
    codeChallenge: "x".repeat(43),
    codeChallengeMethod: "S256",
  };

  test("one concurrent claimant and one concurrent recipient win", async () => {
    await storeDeviceLogin(db, auth, "ABCD1234", "secret-a");
    expect(
      (
        await Promise.all([
          claimDeviceApproval(db, auth),
          claimDeviceApproval(db, auth),
        ])
      ).sort((left, right) => Number(left) - Number(right)),
    ).toEqual([false, true]);
    expect(await readDevicePoll(db, "wrong-secret", auth.clientId)).toEqual({
      error: "expired_token",
    });
    expect(await readDevicePoll(db, "secret-a", "wrong-client")).toEqual({
      error: "expired_token",
    });
    expect(await finishDeviceApproval(db, auth.state, "real-code")).toBe(true);
    const polls = await Promise.all([
      readDevicePoll(db, "secret-a", auth.clientId),
      readDevicePoll(db, "secret-a", auth.clientId),
    ]);
    expect(polls.filter((value) => "code" in value)).toEqual([
      { code: "real-code" },
    ]);
    expect(
      await db
        .prepare("SELECT count(*) FROM device_sessions")
        .first("count(*)"),
    ).toBe(0);
  });

  test("expiry and poll interval enforce both sides of their boundaries", async () => {
    vi.spyOn(Date, "now").mockReturnValue(100_000);
    await storeDeviceLogin(db, auth, "ABCD1234", "secret-a");
    expect(await readDevicePoll(db, "secret-a", auth.clientId)).toEqual({
      error: "authorization_pending",
    });
    vi.spyOn(Date, "now").mockReturnValue(104_999);
    expect(await readDevicePoll(db, "secret-a", auth.clientId)).toEqual({
      error: "slow_down",
    });
    vi.spyOn(Date, "now").mockReturnValue(105_000);
    expect(await readDevicePoll(db, "secret-a", auth.clientId)).toEqual({
      error: "authorization_pending",
    });
    vi.spyOn(Date, "now").mockReturnValue(699_999);
    expect(await readDeviceActivation(db, "ABCD1234")).toEqual(auth);
    vi.spyOn(Date, "now").mockReturnValue(700_000);
    expect(await readDeviceActivation(db, "ABCD1234")).toBeNull();
    expect(await claimDeviceApproval(db, auth)).toBe(false);
    expect(await readDevicePoll(db, "secret-a", auth.clientId)).toEqual({
      error: "expired_token",
    });
  });

  test("collisions cannot overwrite a session and failed issuance is terminal", async () => {
    expect(await storeDeviceLogin(db, auth, "ABCD1234", "secret-a")).toBe(true);
    expect(
      await storeDeviceLogin(
        db,
        { ...auth, state: "device:other" },
        "ABCD1234",
        "secret-b",
      ),
    ).toBe(false);
    expect(await readDeviceActivation(db, "ABCD1234")).toEqual(auth);
    expect(await claimDeviceApproval(db, auth)).toBe(true);
    await rejectDeviceLogin(db, auth, "failed");
    expect(await readDevicePoll(db, "secret-a", auth.clientId)).toEqual({
      error: "server_error",
    });
    expect(await finishDeviceApproval(db, auth.state, "late-code")).toBe(false);
  });
});
