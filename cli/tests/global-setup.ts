import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    /** src/app.ts bundled once per run, for tests that spawn the CLI. */
    cliBundle: string;
  }
}

/**
 * The integration tests start the CLI hundreds of times, and Bun would
 * transpile every source module on each start. One bundle more than halves it.
 */
export default async function setup(project: TestProject) {
  const directory = await mkdtemp(join(tmpdir(), "machine-memory-bundle-"));
  const cliBundle = join(directory, "app.js");
  await promisify(execFile)("bun", [
    "build",
    "--target=bun",
    resolve(import.meta.dirname, "../src/app.ts"),
    "--outfile",
    cliBundle,
  ]);
  project.provide("cliBundle", cliBundle);
  return () => rm(directory, { recursive: true, force: true });
}
