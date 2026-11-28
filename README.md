# machine-memory

Persistent project-scoped memory for LLM agents.

Stores facts, decisions, references, status snapshots, and other project context so future agent sessions can recall them.

Machine Memory gives LLM agents a persistent, project-scoped place to store and retrieve facts, decisions, references, and short-lived status snapshots.

## [Official Docs](https://machine-memory.jfa.dev/)

## Monorepo layout

This repository is a monorepo:

- `docs/` — The documentation site, built with [Nimbus Docs](https://nimbus-docs.com/).
- `cli/` — The `machine-memory` command-line interface for managing memories, built with [Effect](https://www.effect.website/)
- `api/` — Authenticated REST Worker for interacting with the memories and embeddings database, built with [Effect](https://www.effect.website/).
- `mcp/` — MCP + GitHub OAuth Worker, built with [Effect](https://www.effect.website/) and [Model Context Protocol](https://modelcontextprotocol.io/).
- `router/` — Public edge router, built with [Hono](https://hono.dev/).
- `iac/` — Infrastructure as Code stack for CI, built with [Alchemy](https://alchemy.run/).

## Scripts

Every package defines the same verbs, and the root runs each one in every workspace with `bun run --workspaces`. Reach one package with `--cwd`, for example `bun run --cwd cli test`.

| Script                                              | Writes files | What it does                                                                                                               |
| --------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `bun run check`                                     | no           | The gate: `lint`, `format:check`, `typecheck`, `test`, then the package's `<thing>:check` scripts.                         |
| `bun run fix`                                       | yes          | `lint:fix`, then `format`.                                                                                                 |
| `bun run lint` / `lint:fix`                         | no / yes     | `oxlint --type-aware --type-check`.                                                                                        |
| `bun run format` / `format:check`                   | yes / no     | `oxfmt`.                                                                                                                   |
| `bun run typecheck`                                 | no           | `effect-tsgo tsrs --noEmit`: TypeScript and Effect diagnostics in one pass. The policy is in `tsconfig.base.json`.         |
| `bun run test`                                      | no           | Each package's suite, run once, with vitest.                                                                               |
| `bun run plan` / `deploy` / `ci:deploy` / `destroy` | no           | Alchemy against the `production` stage, from `iac/`. `ci:deploy` is the non-interactive deploy, with `--yes --adopt`.      |
| `bun run ci:build`                                  | no           | What the Workers Builds `stable` trigger runs before `ci:deploy`: `bun run check`. The deploy builds the docs site itself. |

`bun install` runs `prepare`, which patches tsrs and oxlint with the Effect builds (`effect-tsgo patch --no-typescript --tsrs --oxlint`). Bun is pinned once, in `packageManager`, and tool versions are pinned in the root `catalogs`. Bump `@effect/tsgo`, `tsrs` and `oxlint` together: `prepare` fails the install on a tsrs or oxlint version that `@effect/tsgo` does not support.

## CI and releases

GitHub Actions runs the check, and Cloudflare Workers Builds only deploys, so no Cloudflare API token lives in GitHub secrets.

- `.github/workflows/ci.yml` runs `bun run check` on every push to any branch and on every pull request. `stable` and `master` should require its `check` job (shown as `CI / check`) to pass before merging.
- Workers Builds on the `machine-memory-router` Worker has one trigger, for `stable`. Its settings live in the Cloudflare dashboard, so they are recorded here. There is no trigger for other branches.

| Setting           | Production trigger                                               |
| ----------------- | ---------------------------------------------------------------- |
| Branches          | `stable`                                                         |
| Root directory    | `/`                                                              |
| Build command     | `bun run ci:build`: `bun run check` again, just before deploying |
| Deploy command    | `bun run ci:deploy`                                              |
| Build watch paths | include `*`, exclude none                                        |
| Build cache       | on                                                               |
| Build variables   | none: Bun comes from `packageManager`                            |

Deploying is a merge from `master` into `stable`. `.github/workflows/release.yml` publishes the CLI when a `v<version>` tag matching `cli/package.json` is pushed: it runs `bun run check`, builds each target with `bun run --cwd cli build:<target>`, and attaches the archives and `checksums.txt` to a GitHub release. Dependabot keeps the SHA-pinned actions in both workflows current.

## Exceptions to the scripts standard

| Where                             | Exception                                                                                                                                                                                                                                                                   | Why                                                                                                                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/`                           | `typecheck` is `astro check`. `lint` is `lint:oxlint` (plain `oxlint src`), `lint:astro` (ESLint) and `lint:docs`, which runs `astro build` before `nimbus-docs lint`. `format` runs Prettier on `src/` as well as oxfmt. It keeps its own `typescript` 6 and has no tests. | tsrs and oxlint cannot parse `.astro` files, and type-aware oxlint reports false TS2307 errors for Astro component imports. `@astrojs/check` needs TypeScript 5 or 6. `nimbus-docs lint` checks links against routes that only a build writes. |
| `docs/`                           | `check` ends with `sync:mcp:check`, which fails if `docs/public/init-mcp*` are out of date with the CLI's memory block; `sync:mcp` rewrites them and `build` runs it.                                                                                                       | The installers embed generated text and are tracked files.                                                                                                                                                                                     |
| Root                              | `check`, `fix`, `format` and `format:check` also run oxfmt on the root's own files after the fan-out.                                                                                                                                                                       | Those files belong to no workspace.                                                                                                                                                                                                            |
| Root `oxlint.config.ts`           | Turns off `effecttsgo/any-unknown-in-error-context` and `effecttsgo/schema-class-missing-brand` from the `@effect/tsgo` preset.                                                                                                                                             | `tsconfig.base.json` owns the Effect diagnostic policy and turns both off, with the reasons there.                                                                                                                                             |
| Release                           | The matrix calls `bun run --cwd cli build:<target>` and renames the binary to `machine-memory` (`.exe` on Windows) inside the archive.                                                                                                                                      | Only `cli` builds a binary. `machine-memory upgrade` and `docs/public/install*` expect that name in the archive.                                                                                                                               |
| `machine-memory remote provision` | Runs `alchemy deploy --yes` with Alchemy's default stage.                                                                                                                                                                                                                   | It deploys an operator's own stack, which earlier versions created on that default stage.                                                                                                                                                      |
