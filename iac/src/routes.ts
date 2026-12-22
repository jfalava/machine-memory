import type { RouterConfigFor, Upstream } from "@jfalava/router";

type RouterTable = RouterConfigFor<
  Record<"API" | "MCP" | "DOCS_WORKER", Upstream>
>;

/**
 * Docs site path prefixes (content + generated asset trees under the site root).
 * Keep in sync with docs/dist top-level dirs after a docs build.
 */
const DOCS_MOUNTS = [
  "/docs",
  "/human",
  "/infrastructure",
  "/installation",
  "/machine",
  "/troubleshooting",
  "/og",
  "/pagefind",
  "/_astro",
  "/_nimbus",
  "/fonts",
];

/** Single docs files outside those mounts, which cover nothing beneath them. */
const DOCS_FILES = [
  "index.md",
  ".well-known/ard.json",
  ".well-known/ai-catalog.json",
  "llms.txt",
  "llms-full.txt",
  "robots.txt",
  "og.jpg",
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "android-chrome-192x192.png",
  "android-chrome-512x512.png",
  "site.webmanifest",
  "sitemap.xml",
  "sitemap-0.xml",
  "sitemap-index.xml",
  "install",
  "install.ps1",
  "init-mcp",
  "init-mcp.ps1",
  "404",
  "404.html",
];

/**
 * The public paths, for @jfalava/router. Only these are served: anything else
 * gets a 418, so bots probing for WordPress and the like never reach a Worker.
 * A new API or MCP route needs an entry here.
 */
export const routerTable: RouterTable = {
  routes: [
    // MCP protocol; the docs about it live under /docs/mcp.
    { path: "/mcp", binding: "MCP" },
    // OAuth and device login, owned by the MCP Worker.
    { path: "/device/start", binding: "MCP", exact: true },
    { path: "/device/poll", binding: "MCP", exact: true },
    { path: "/activate", binding: "MCP", exact: true },
    { path: "/authorize", binding: "MCP" },
    { path: "/callback", binding: "MCP" },
    { path: "/token", binding: "MCP" },
    { path: "/register", binding: "MCP" },
    { path: "/.well-known/oauth-authorization-server", binding: "MCP" },
    { path: "/.well-known/oauth-protected-resource", binding: "MCP" },
    // REST API
    { path: "/query", binding: "API", exact: true },
    { path: "/migrate", binding: "API" },
    { path: "/vectorize", binding: "API" },
    { path: "/product", binding: "API" },
    { path: "/status", binding: "API", exact: true },
    // A deployment without docs has no DOCS_WORKER, and answers these with 404.
    {
      path: "/",
      binding: "DOCS_WORKER",
      optional: true,
      allowedPathPrefixes: ["/", ...DOCS_MOUNTS],
      allowedPathPatterns: [
        `^/(?:${DOCS_FILES.map((name) => name.replaceAll(".", String.raw`\.`)).join("|")})$`,
      ],
    },
  ],
};
