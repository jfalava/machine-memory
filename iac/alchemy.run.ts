import * as Cloudflare from "@alchemy.run/cloudflare";
import { defineRouter } from "@jfalava/router";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import { retain } from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";

import Api from "../api/src/worker";
import Mcp from "../mcp/src/worker";
import {
  deployConfig,
  deployDocs,
  deployDomain,
  docsWorkerName,
  routerName,
  stackName,
} from "./src/config";
import { Database, OAuthKv } from "./src/database";
import { routerTable } from "./src/routes";
import { bindApplicationSecrets } from "./src/secrets";
import { createVectorMetadataIndexes, VectorIndex } from "./src/vectorize";

/**
 * Multi-worker stack (manifold pattern):
 * - API: authenticated REST (/query, /migrate, /vectorize/*)
 * - MCP: OAuth + /mcp tools
 * - Docs (optional): static site behind explicit docs mounts on the router
 * - Router: sole public entry (custom domain or workers.dev), the Worker of
 *   @jfalava/router with the route table in src/routes.ts
 *
 * Worker sources live in ../api and ../mcp. This package owns IaC only.
 */
export default Alchemy.Stack(
  stackName,
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const database = yield* Database;
    const vectorIndex = yield* VectorIndex;
    const oauthKv = yield* OAuthKv;
    const metadataIndexes = createVectorMetadataIndexes(vectorIndex.indexName);
    yield* metadataIndexes.status;
    yield* metadataIndexes.memoryType;
    yield* metadataIndexes.certainty;

    const api = yield* Api;
    const mcp = yield* Mcp;
    yield* bindApplicationSecrets(api, mcp, deployConfig.secretsStore);

    const docsWorker = deployDocs
      ? yield* Cloudflare.Website.StaticSite("machine-memory-docs", {
          name: docsWorkerName,
          cwd: "../docs",
          command: "bun run build",
          outdir: "dist",
          main: "./src/docs-worker.ts",
          workersDev: false,
          assets: {
            notFoundHandling: "404-page",
            runWorkerFirst: true,
          },
        })
      : undefined;

    const privateWorkers = { API: api, MCP: mcp };
    const services =
      docsWorker === undefined
        ? privateWorkers
        : { ...privateWorkers, DOCS_WORKER: docsWorker };

    // Holds the lists of blocked countries and crawlers, edited in the Cloudflare
    // dashboard. The router answers 503 to everyone without it, so it is always
    // bound. The router's name is unique in an account, and so is this title.
    const blocklist = yield* Cloudflare.KV.Namespace(
      "machine-memory-router-blocklist",
      { title: `${routerName}-blocklist` },
    ).pipe(adopt(true), retain());

    const routerBase = {
      name: routerName,
      main: import.meta.resolve("@jfalava/router/worker"),
      workersDev: deployDomain === undefined,
      env: {
        ...services,
        ROUTER: defineRouter(services, routerTable),
        ROUTER_BLOCKLIST: blocklist,
      },
    };
    const routerProps =
      deployDomain === undefined
        ? routerBase
        : { ...routerBase, domain: deployDomain };

    const router = yield* Cloudflare.Worker(
      "machine-memory-router",
      routerProps,
    );

    return {
      url: router.url.as<string>(),
      routerUrl: router.url.as<string>(),
      databaseName: database.databaseName,
      vectorIndexName: vectorIndex.indexName.as<string>(),
      oauthKvName: oauthKv.title,
      docs: deployDocs,
      domain: deployDomain ?? null,
      workers: deployConfig.workers,
    };
  }),
);
