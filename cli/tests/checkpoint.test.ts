import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { beforeEach, expect, it } from "vitest";

import { decodeCliOutput } from "./fixtures/cli-output";

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "checkpoint-"));
  execFileSync("git", ["init", "--quiet"], { cwd });
  execFileSync(
    "git",
    ["remote", "add", "origin", "https://github.com/example/project.git"],
    { cwd },
  );
  return () => rmSync(cwd, { recursive: true, force: true });
});

function checkpoint(...flags: string[]) {
  return execFileSync(
    "bun",
    ["run", resolve("src/app.ts"), "checkpoint", "--local", ...flags],
    {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        MACHINE_MEMORY_DB_PATH: join(cwd, ".git", "memory.db"),
        MACHINE_MEMORY_REPO: undefined,
      },
    },
  );
}

it("leads with review and shortens classification actions without dropping fields", () => {
  const full = checkpoint("--files", "draft.ts");
  const compact = checkpoint("--files", "draft.ts", "--json-min");
  expect(full).toMatch(/^\{"review":/);
  expect(compact).toMatch(/^\{"review":/);
  const original = decodeCliOutput(full);
  const minimal = decodeCliOutput(compact);
  expect(Object.keys(minimal)).toEqual(Object.keys(original));
  expect(minimal.classification?.map(({ group }) => group)).toEqual(
    original.classification?.map(({ group }) => group),
  );
  expect(
    minimal.classification?.every((row) => typeof row.action === "string"),
  ).toBe(true);
  expect(compact.length).toBeLessThan(full.length);
  expect(full).toContain("machine-memory add");
  expect(compact).not.toContain("machine-memory add");
});

it("reports missing HEAD and still uses untracked files", () => {
  const empty = decodeCliOutput(checkpoint());
  expect(empty["files_source"]).toBe("none");
  expect(empty["files_note"]).toContain("Git could not");
  const last = decodeCliOutput(checkpoint("--last-commit"));
  expect(last["files_source"]).toBe("none");
  expect(last["files_note"]).toContain("last commit");
  writeFileSync(join(cwd, "draft.ts"), "");
  const partial = decodeCliOutput(checkpoint("--json-min"));
  expect(partial["files_note"]).toContain("Git could not");
  expect(partial).toMatchObject({
    files_source: "working_tree",
    files: ["draft.ts"],
  });
});

it("does not infer local files for an explicit repository", () => {
  writeFileSync(join(cwd, "draft.ts"), "");
  const flags = ["--repo", "example/other"];
  const explicit = decodeCliOutput(checkpoint(...flags));
  expect(explicit).toMatchObject({ files_source: "none", files: [] });
  expect(explicit).not.toHaveProperty("files_note");
  expect(
    decodeCliOutput(checkpoint(...flags, "--files", "other.ts")),
  ).toMatchObject({ files_source: "flag", files: ["other.ts"] });
});
