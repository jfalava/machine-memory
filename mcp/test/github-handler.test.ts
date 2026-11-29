import type {
  AuthRequest,
  OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Mock } from "vitest";

import { githubHandler } from "../src/auth/github-handler";
import type { OAuthEnv } from "../src/auth/oauth-provider";
import {
  bindStateToSession,
  createOAuthState,
  isAllowedGithubUserId,
} from "../src/auth/oauth-utils";

type StoredValues = Map<string, string>;

function unexpected(name: string): () => never {
  return () => {
    throw new Error(`Unexpected ${name} access`);
  };
}

function testKv(values: StoredValues): KVNamespace {
  // SAFETY: the OAuth state helpers only call get, put, and delete.
  return {
    delete: async (key: string) => {
      values.delete(key);
    },
    get: async (
      key: string | string[],
    ): Promise<string | null | Map<string, string | null>> => {
      if (Array.isArray(key)) {
        return new Map(key.map((name) => [name, values.get(name) ?? null]));
      }
      return values.get(key) ?? null;
    },
    put: async (key: string, value: string) => {
      values.set(key, value);
    },
    list: unexpected("KV list"),
    getWithMetadata: unexpected("KV getWithMetadata"),
  } as KVNamespace;
}

function testEnv(
  kv: KVNamespace,
  completeAuthorization: OAuthHelpers["completeAuthorization"],
  allowedUserId = "42",
): OAuthEnv {
  return {
    api: { fetch: vi.fn<typeof fetch>() },
    apiToken: "api-token",
    // Ordinary browser OAuth must never touch the device database.
    // SAFETY: every device database member throws, so none is reached.
    OAUTH_DEVICES: {
      prepare: unexpected("device database"),
      batch: unexpected("device database"),
      exec: unexpected("device database"),
      withSession: unexpected("device database"),
      dump: unexpected("device database"),
    } as D1Database,
    MACHINE_MEMORY_COOKIE_ENCRYPTION_KEY: "cookie-secret",
    MACHINE_MEMORY_GITHUB_ALLOWED_USER_ID: allowedUserId,
    MACHINE_MEMORY_GITHUB_CLIENT_ID: "client-id",
    MACHINE_MEMORY_GITHUB_CLIENT_SECRET: "client-secret",
    OAUTH_KV: kv,
    // SAFETY: the GitHub callback only calls completeAuthorization.
    OAUTH_PROVIDER: { completeAuthorization } as OAuthHelpers,
  };
}

const AUTH_REQUEST: AuthRequest = {
  clientId: "mcp-client",
  codeChallenge: undefined,
  codeChallengeMethod: undefined,
  issuer: undefined,
  redirectUri: "https://client.test/callback",
  resource: undefined,
  responseType: "code",
  scope: ["mcp:read", "mcp:write"],
  state: "client-state",
};

async function callbackResponse(
  githubUserId: number,
  allowedUserId = "42",
  tokenResponse: {
    format: "form" | "json";
    accessToken?: string;
    error?: string;
  } = { format: "form", accessToken: "github-access-token" },
): Promise<{
  response: Response;
  completeAuthorization: Mock<OAuthHelpers["completeAuthorization"]>;
  fetchMock: Mock<typeof fetch>;
}> {
  const values = new Map<string, string>();
  const kv = testKv(values);
  const { stateToken } = await createOAuthState(AUTH_REQUEST, kv);
  const { setCookie } = await bindStateToSession(stateToken);
  const completeAuthorization = vi.fn<OAuthHelpers["completeAuthorization"]>(
    async () => ({
      redirectTo: "https://client.test/callback?code=machine-memory-token",
    }),
  );
  const tokenResponseBody =
    tokenResponse.format === "json"
      ? // JSON serialization omits whichever fields are undefined.
        Response.json({
          access_token: tokenResponse.accessToken,
          error: tokenResponse.error,
        })
      : new Response("access_token=github-access-token", {
          headers: { "content-type": "application/x-www-form-urlencoded" },
        });
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(tokenResponseBody)
    .mockResolvedValueOnce(
      Response.json({
        email: "allowed@example.com",
        id: githubUserId,
        login: "different-from-numeric-id",
        name: "Allowed User",
      }),
    );
  vi.stubGlobal("fetch", fetchMock);

  const fetchHandler = githubHandler.fetch;
  if (fetchHandler === undefined) {
    throw new Error("GitHub handler does not expose fetch");
  }
  // SAFETY: the callback handler does not inspect the execution context.
  const executionContext = {} as ExecutionContext;
  // SAFETY: the callback handler does not read Cloudflare request properties.
  const request = new Request(
    `https://mcp.test/callback?code=oauth-code&state=${stateToken}`,
    {
      headers: { Cookie: setCookie },
    },
  ) as Parameters<typeof fetchHandler>[0];
  const response = await fetchHandler(
    request,
    testEnv(kv, completeAuthorization, allowedUserId),
    executionContext,
  );
  return { completeAuthorization, fetchMock, response };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MCP GitHub user allowlist", () => {
  test.each([
    [42, "42", true],
    [42, "43", false],
    [42, "different-from-numeric-id", false],
    [undefined, "42", false],
  ] as const)(
    "compares numeric GitHub IDs exactly",
    (userId, allowed, expected) => {
      expect(isAllowedGithubUserId(userId, allowed)).toBe(expected);
    },
  );

  test("completes OAuth only for the configured numeric GitHub ID", async () => {
    const allowed = await callbackResponse(42);
    expect(allowed.response.status).toBe(302);
    expect(allowed.completeAuthorization.mock.calls[0]?.[0]).toMatchObject({
      props: { githubUserId: 42 },
    });

    const denied = await callbackResponse(43);
    expect(denied.response.status).toBe(403);
    expect(await denied.response.text()).toContain("not authorized");
    expect(denied.completeAuthorization).not.toHaveBeenCalled();
  });

  test("accepts GitHub's JSON token response", async () => {
    const result = await callbackResponse(42, "42", {
      format: "json",
      accessToken: "github-access-token",
    });

    expect(result.response.status).toBe(302);
    expect(result.completeAuthorization).toHaveBeenCalled();
    const [tokenUrl, tokenInit] = result.fetchMock.mock.calls[0] ?? [];
    expect(tokenUrl).toBe("https://github.com/login/oauth/access_token");
    expect(tokenInit?.headers).toMatchObject({ Accept: "application/json" });
  });

  test("reports a GitHub token exchange error without exposing a token", async () => {
    const result = await callbackResponse(42, "42", {
      format: "json",
      error: "bad_verification_code",
    });

    expect(result.response.status).toBe(400);
    expect(await result.response.text()).toBe(
      "GitHub token exchange failed: bad_verification_code",
    );
    expect(result.completeAuthorization).not.toHaveBeenCalled();
  });
});

describe("GET /authorize request errors", () => {
  // Same fields workers-oauth-provider 1.2.1 sets on its AuthorizationError.
  function authorizationError(
    code: string,
    description: string,
    redirectTo?: string,
  ): Error {
    return Object.assign(new Error(description), {
      name: "AuthorizationError",
      code,
      description,
      redirectTo,
    });
  }

  async function authorizeResponse(error: Error): Promise<Response> {
    const fetchHandler = githubHandler.fetch;
    if (fetchHandler === undefined) {
      throw new Error("GitHub handler does not expose fetch");
    }
    const env = testEnv(testKv(new Map()), vi.fn());
    const parseAuthRequest: OAuthHelpers["parseAuthRequest"] = async () => {
      throw error;
    };
    // SAFETY: GET /authorize only calls parseAuthRequest before failing.
    const provider = { parseAuthRequest } as OAuthHelpers;
    // SAFETY: the authorize handler does not read Cloudflare request properties.
    const request = new Request(
      "https://mcp.test/authorize?client_id=unknown",
    ) as Parameters<typeof fetchHandler>[0];
    // SAFETY: the authorize handler does not inspect the execution context.
    const executionContext = {} as ExecutionContext;
    return fetchHandler(
      request,
      { ...env, OAUTH_PROVIDER: provider },
      executionContext,
    );
  }

  test("answers an unknown client with a 400 OAuth error", async () => {
    const response = await authorizeResponse(
      authorizationError("invalid_request", "Invalid client_id"),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      error: "invalid_request",
      error_description: "Invalid client_id",
    });
  });

  test("redirects errors to the provider-validated redirect_uri", async () => {
    const redirectTo =
      "https://client.test/callback?error=invalid_scope&state=client-state";
    const response = await authorizeResponse(
      authorizationError("invalid_scope", "Unsupported scope", redirectTo),
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(redirectTo);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  test("keeps internal failures out of the client error path", async () => {
    await expect(
      authorizeResponse(new Error("KV unavailable")),
    ).rejects.toThrow("KV unavailable");
  });
});
