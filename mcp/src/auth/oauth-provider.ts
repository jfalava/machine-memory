import type {
  OAuthHelpers,
  OAuthProvider,
} from "@cloudflare/workers-oauth-provider";
// Type-only, so it is erased; the runtime module loads through the dynamic import below.
import type * as WorkersOAuthProvider from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";

import { createMemoryServer } from "../mcp/tools";
import { MCP_SCOPES } from "../mcp/types";
import type { McpBindings } from "../mcp/types";
import { githubHandler } from "./github-handler";
import { AUTHORIZE_ENDPOINT, isAllowedGithubUserId } from "./oauth-utils";

const SUPPORTED_SCOPES = Object.values(MCP_SCOPES);

/**
 * Runtime bindings required by the OAuth provider and the MCP tools it
 * protects. `OAUTH_KV` is provider-owned; `api`/`apiToken` are the API
 * service binding and bearer token the gateway tools POST `/product/*`
 * through. `OAUTH_PROVIDER` is injected by the provider at request time
 * before handlers run.
 */
export type OAuthEnv = McpBindings & {
  readonly OAUTH_KV: KVNamespace;
  readonly OAUTH_DEVICES: D1Database;
  readonly MACHINE_MEMORY_GITHUB_CLIENT_ID: string;
  readonly MACHINE_MEMORY_GITHUB_CLIENT_SECRET: string;
  readonly MACHINE_MEMORY_GITHUB_ALLOWED_USER_ID: string;
  readonly MACHINE_MEMORY_COOKIE_ENCRYPTION_KEY: string;
  readonly OAUTH_PROVIDER?: OAuthHelpers;
};

/**
 * The provider package top-level imports `cloudflare:workers`, which only
 * workerd resolves. Load it lazily so importing this module outside the
 * Worker runtime (the Alchemy CLI stack import under Bun, typechecking)
 * never trips on the builtin specifier; the import rejects there and the
 * fallback `undefined` keeps the module graph loadable.
 */
const providerModule: Promise<typeof WorkersOAuthProvider | undefined> =
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- loading must not block the module graph; see above.
  import("@cloudflare/workers-oauth-provider").catch(() => undefined);

/**
 * Builds the OAuth 2.1 provider protecting the `/mcp` route.
 *
 * The OAuth provider owns token issuance, refresh, revocation, client
 * registration, and RFC 9728 discovery. The `apiHandler` delegates to the
 * stateless MCP handler; the `defaultHandler` owns GitHub authentication
 * and the consent page at `/authorize`.
 *
 * The provider is a plain handler, not an Effect, so it is composed inside
 * the Alchemy worker's Effect fetch handler via the `toWeb`/`fromWeb` bridge.
 * Construction is async because the provider package is loaded lazily at
 * request time, inside the Worker runtime.
 */
export function createOauthProvider(
  resource: string,
): Promise<OAuthProvider<OAuthEnv>> {
  return providerModule.then((mod) => {
    if (mod === undefined) {
      throw new Error(
        "The OAuth provider is only available inside the Worker runtime.",
      );
    }
    // SAFETY: completeAuthorization stores the GitHub identity in ctx.props.
    return new mod.OAuthProvider<OAuthEnv>({
      apiRoute: "/mcp",
      apiHandler: {
        fetch: async (request, env, ctx) => {
          // SAFETY: only these optional fields are read from provider-owned
          // grant props; a missing githubUserId fails closed below.
          const props = ctx.props as
            | { githubUserId?: number; login?: string }
            | undefined;
          if (
            !isAllowedGithubUserId(
              props?.githubUserId,
              env.MACHINE_MEMORY_GITHUB_ALLOWED_USER_ID,
            )
          ) {
            return new Response(
              "This GitHub user is not authorized to access machine-memory.",
              { status: 403 },
            );
          }
          // Grant props contain identity, not effective scopes. Unwrap the
          // access token so refreshed/downscoped tokens cannot inherit the
          // original grant's write permission. Never use the internal default.
          const bearer = request.headers
            .get("authorization")
            ?.match(/^Bearer\s+(\S+)$/i)?.[1];
          const token = bearer
            ? await env.OAUTH_PROVIDER?.unwrapToken(bearer)
            : null;
          if (!token) {
            return new Response("Unauthorized", { status: 401 });
          }
          return createMcpHandler(() =>
            createMemoryServer(env, props?.login, token.scope),
          )(request, env, ctx);
        },
      },
      defaultHandler: githubHandler,
      authorizeEndpoint: AUTHORIZE_ENDPOINT,
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      scopesSupported: SUPPORTED_SCOPES,
      resourceMetadata: {
        resource,
        scopes_supported: SUPPORTED_SCOPES,
        resource_name: "Machine Memory MCP",
      },
    });
  });
}
