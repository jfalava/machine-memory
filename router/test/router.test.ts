import { describe, expect, it } from "vitest";

import router from "../src/index";
import type { Env, ServiceFetcher } from "../src/index";

interface RecordedRequest {
  pathname: string;
  search: string;
  method: string;
}

interface RecordedCalls {
  readonly API: RecordedRequest[];
  readonly MCP: RecordedRequest[];
  readonly DOCS_WORKER: RecordedRequest[];
}

type BindingName = keyof RecordedCalls;

interface TestEnv {
  readonly calls: RecordedCalls;
  readonly env: Env;
}

function makeEnv(withDocs = true): TestEnv {
  const calls: RecordedCalls = {
    API: [],
    MCP: [],
    DOCS_WORKER: [],
  };

  const stub = (binding: BindingName): ServiceFetcher => ({
    fetch: async (input: Request | string, init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      calls[binding].push({
        pathname: url.pathname,
        search: url.search,
        method: request.method,
      });
      return new Response(`${binding}-ok`, { status: 200 });
    },
  });

  const api = stub("API");
  const mcp = stub("MCP");
  const env: Env = withDocs
    ? { API: api, MCP: mcp, DOCS_WORKER: stub("DOCS_WORKER") }
    : { API: api, MCP: mcp };
  return { calls, env };
}

const request = (path: string, withDocs = true) => {
  const { calls, env } = makeEnv(withDocs);
  const response = router.request(path, {}, env);
  return { response, calls };
};

describe("router", () => {
  it.each(["/device/start", "/device/poll", "/activate"])(
    "%s forwards POST bodies to MCP",
    async (path) => {
      const { calls, env } = makeEnv();
      const response = await router.request(
        `https://mm.example${path}`,
        {
          method: "POST",
          body: "client_id=test",
        },
        env,
      );
      expect(response.status).toBe(200);
      expect(calls.MCP).toEqual([
        { pathname: path, search: "", method: "POST" },
      ]);
      expect(calls.DOCS_WORKER).toEqual([]);
    },
  );

  it("/mcp goes to MCP with path intact", async () => {
    const { response, calls } = request("https://mm.example/mcp");
    await response;
    expect(calls.MCP.map((c) => c.pathname)).toEqual(["/mcp"]);
    expect(calls.DOCS_WORKER).toEqual([]);
  });

  it("/mcp/* stays on MCP (not docs)", async () => {
    const { response, calls } = request("https://mm.example/mcp/session/x");
    await response;
    expect(calls.MCP.map((c) => c.pathname)).toEqual(["/mcp/session/x"]);
    expect(calls.DOCS_WORKER).toEqual([]);
  });

  it("OAuth paths go to MCP", async () => {
    const { response, calls } = request(
      "https://mm.example/authorize?client_id=1",
    );
    await response;
    expect(calls.MCP[0]?.pathname).toBe("/authorize");
    expect(calls.MCP[0]?.search).toBe("?client_id=1");
  });

  it("/.well-known oauth discovery goes to MCP", async () => {
    const { response, calls } = request(
      "https://mm.example/.well-known/oauth-authorization-server",
    );
    await response;
    expect(calls.MCP.map((c) => c.pathname)).toEqual([
      "/.well-known/oauth-authorization-server",
    ]);
  });

  it("/query goes to API", async () => {
    const { response, calls } = request("https://mm.example/query");
    await response;
    expect(calls.API.map((c) => c.pathname)).toEqual(["/query"]);
  });

  it("/migrate/links goes to API", async () => {
    const { response, calls } = request("https://mm.example/migrate/links");
    await response;
    expect(calls.API.map((c) => c.pathname)).toEqual(["/migrate/links"]);
  });

  it("/vectorize/search goes to API", async () => {
    const { response, calls } = request("https://mm.example/vectorize/search");
    await response;
    expect(calls.API.map((c) => c.pathname)).toEqual(["/vectorize/search"]);
  });

  it("/status goes to API", async () => {
    const { response, calls } = request("https://mm.example/status");
    await response;
    expect(calls.API.map((c) => c.pathname)).toEqual(["/status"]);
  });

  it("/product/query goes to API", async () => {
    const { response, calls } = request("https://mm.example/product/query");
    await response;
    expect(calls.API.map((c) => c.pathname)).toEqual(["/product/query"]);
  });

  it("/product/list-repositories goes to API", async () => {
    const { response, calls } = request(
      "https://mm.example/product/list-repositories",
    );
    await response;
    expect(calls.API.map((c) => c.pathname)).toEqual([
      "/product/list-repositories",
    ]);
  });

  it("docs paths and root go to docs", async () => {
    const { response, calls } = request("https://mm.example/docs/mcp/overview");
    await response;
    expect(calls.DOCS_WORKER.map((c) => c.pathname)).toEqual([
      "/docs/mcp/overview",
    ]);
    expect(calls.MCP).toEqual([]);
  });

  it("root goes to docs", async () => {
    const { response, calls } = request("https://mm.example/");
    await response;
    expect(calls.DOCS_WORKER.map((c) => c.pathname)).toEqual(["/"]);
  });

  it("docs asset prefixes go to docs", async () => {
    const { response, calls } = request(
      "https://mm.example/_astro/BaseLayout.abc123.css",
    );
    await response;
    expect(calls.DOCS_WORKER.map((c) => c.pathname)).toEqual([
      "/_astro/BaseLayout.abc123.css",
    ]);
  });

  it("known docs page goes to docs", async () => {
    const { response, calls } = request("https://mm.example/installation");
    await response;
    expect(calls.DOCS_WORKER.map((c) => c.pathname)).toEqual(["/installation"]);
  });

  it("without docs binding, known docs path is 404", async () => {
    const { response, calls } = request(
      "https://mm.example/installation",
      false,
    );
    const result = await response;
    expect(result.status).toBe(404);
    expect(calls.DOCS_WORKER).toEqual([]);
    expect(calls.API).toEqual([]);
    expect(calls.MCP).toEqual([]);
  });

  it("returns 418 for requests outside configured mounts", async () => {
    const { response, calls } = request("https://mm.example/blog/wp/v2/users");
    const result = await response;
    expect(result.status).toBe(418);
    expect(await result.text()).toBe("I'm a teapot");
    expect(calls.DOCS_WORKER).toEqual([]);
    expect(calls.API).toEqual([]);
    expect(calls.MCP).toEqual([]);
  });

  it("returns 418 for wordpress rest_route probes", async () => {
    const { response, calls } = request(
      "https://mm.example/blog/?rest_route=%2Fwp%2Fv2%2Fposts",
    );
    const result = await response;
    expect(result.status).toBe(418);
    expect(await result.text()).toBe("I'm a teapot");
    expect(calls.DOCS_WORKER).toEqual([]);
  });

  it("returns 418 for unknown top-level paths", async () => {
    const { response, calls } = request("https://mm.example/wp-admin.php");
    const result = await response;
    expect(result.status).toBe(418);
    expect(calls.DOCS_WORKER).toEqual([]);
  });
});
