import { defineRouter } from "@jfalava/router";
import worker from "@jfalava/router/worker";
import { describe, expect, it } from "vitest";

import { routerTable } from "../src/routes";

type BindingName = "API" | "MCP" | "DOCS_WORKER";

/** Sends a request through the package's Worker with the table iac deploys. */
async function send(path: string, init?: RequestInit, withDocs = true) {
  const forwarded: string[] = [];
  const upstream = (binding: BindingName) => ({
    fetch: async (request: Request) => {
      const { pathname, search } = new URL(request.url);
      forwarded.push(
        `${binding} ${request.method} ${pathname}${search} ${await request.text()}`.trim(),
      );
      return new Response(`${binding}-ok`);
    },
  });
  const services = {
    API: upstream("API"),
    MCP: upstream("MCP"),
    ...(withDocs && { DOCS_WORKER: upstream("DOCS_WORKER") }),
  };
  const response = await worker.fetch(
    new Request(`https://mm.example${path}`, init),
    {
      ...services,
      ROUTER: defineRouter(services, routerTable),
      ROUTER_BLOCKLIST: { get: async () => null },
    },
  );
  return { status: response.status, body: await response.text(), forwarded };
}

describe("the route table", () => {
  it.each<[BindingName, string]>([
    ["MCP", "/mcp"],
    ["MCP", "/mcp/session/x"],
    ["MCP", "/device/start"],
    ["MCP", "/device/poll"],
    ["MCP", "/activate"],
    ["MCP", "/authorize?client_id=1"],
    ["MCP", "/callback?code=c&state=s"],
    ["MCP", "/token"],
    ["MCP", "/register"],
    ["MCP", "/register/client-id"],
    ["MCP", "/.well-known/oauth-authorization-server"],
    ["MCP", "/.well-known/oauth-protected-resource"],
    ["MCP", "/.well-known/oauth-protected-resource/mcp"],
    ["API", "/query"],
    ["API", "/migrate"],
    ["API", "/migrate/links"],
    ["API", "/vectorize/search"],
    ["API", "/product/query"],
    ["API", "/product/list-repositories"],
    ["API", "/status"],
  ])("%s receives %s unchanged", async (binding, path) => {
    const { status, forwarded } = await send(path, {
      method: "POST",
      body: "a=b",
    });
    expect(status).toBe(200);
    expect(forwarded).toEqual([`${binding} POST ${path} a=b`]);
  });

  it.each([
    "/",
    "/docs/mcp/overview",
    "/installation",
    "/installation/",
    "/install",
    "/install.ps1",
    "/robots.txt",
    "/index.md",
    "/.well-known/ard.json",
    "/.well-known/ai-catalog.json",
    "/sitemap.xml",
    "/llms.txt",
    "/og.jpg",
    "/og/docs/mcp/overview.jpg",
    "/_astro/BaseLayout.abc123.css",
  ])("the docs receive %s, or it is a 404 without them", async (path) => {
    expect((await send(path)).forwarded).toEqual([`DOCS_WORKER GET ${path}`]);
    const withoutDocs = await send(path, {}, false);
    expect(withoutDocs.status).toBe(404);
    expect(withoutDocs.forwarded).toEqual([]);
  });

  it.each([
    "/nope",
    "/mcpx",
    "/device",
    "/device/start/x",
    "/activate/x",
    "/query/x",
    "/status/x",
    "/.well-known",
    "/.well-known/nothing",
    "/.well-known/ard.json/x",
    "/.well-known/ardXjson",
    "/indexXmd",
    "/robots.txt/x",
    "/llmsXtxt",
    "/blog/?rest_route=%2Fwp%2Fv2%2Fposts",
    "/wp-admin.php",
  ])("no Worker receives %s", async (path) => {
    for (const withDocs of [true, false]) {
      expect(await send(path, {}, withDocs)).toEqual({
        status: 418,
        body: "I'm a teapot",
        forwarded: [],
      });
    }
  });
});
