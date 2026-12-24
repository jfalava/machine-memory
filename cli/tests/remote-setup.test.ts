import { BunServices } from "@effect/platform-bun";
import { Cause, Effect, Exit, FileSystem } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleInitCommand } from "@/cli/human/init";
import { remoteSetup } from "@/cli/human/remote";
import type { CommandContext } from "@/cli/runtime/context";
import * as databaseConfig from "@/database-config";
import { CommandError } from "@/effect/errors";

const localEnv = {
  MACHINE_MEMORY_DB_URL: undefined,
  MACHINE_MEMORY_API_TOKEN: undefined,
  MACHINE_MEMORY_DB_PATH: undefined,
} satisfies Record<string, string | undefined>;

describe("loadCurrentRemoteConfig", () => {
  it("does not consult the keychain when env already has a Worker URL", async () => {
    let loaded = 0;
    const result = await databaseConfig.loadCurrentRemoteConfig(
      {
        ...localEnv,
        MACHINE_MEMORY_DB_URL: "https://example.workers.dev",
        MACHINE_MEMORY_API_TOKEN: "env-token",
      },
      async () => {
        loaded += 1;
        throw new Error("Secret service is locked");
      },
    );

    expect(loaded).toBe(0);
    expect(result.warningCause).toBeUndefined();
    expect(result.config).toMatchObject({
      kind: "remote",
      token: "env-token",
    });
  });

  it("returns local defaults instead of throwing when the keychain cannot be read", async () => {
    const cause = new Error("Secret service is locked");
    const result = await databaseConfig.loadCurrentRemoteConfig(
      localEnv,
      async () => {
        throw cause;
      },
    );

    expect(result.config).toEqual({ kind: "local" });
    expect(result.warningCause).toBe(cause);
  });

  it("uses stored credentials when the keychain read succeeds", async () => {
    const result = await databaseConfig.loadCurrentRemoteConfig(
      localEnv,
      async () => ({
        url: "https://stored.example/query",
        token: "stored-token",
      }),
    );

    expect(result.warningCause).toBeUndefined();
    expect(result.config).toEqual({
      kind: "remote",
      url: "https://stored.example/query",
      token: "stored-token",
    });
  });
});

describe("remote setup with a locked keychain", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves --url and --token without failing the command", async () => {
    vi.spyOn(databaseConfig, "loadCurrentRemoteConfig").mockResolvedValue({
      config: { kind: "local" },
      warningCause: new Error("Secret service is locked"),
    });
    const save = vi
      .spyOn(databaseConfig, "saveRemoteCredentials")
      .mockResolvedValue(undefined);
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    await Effect.runPromise(
      remoteSetup({
        flags: new Map([
          ["--url", "https://example.workers.dev"],
          ["--token", "secret-token"],
        ]),
        positionals: [],
        command: "setup",
        outputMode: {
          brief: false,
          jsonMin: false,
          pretty: false,
          quiet: false,
        },
        database: undefined,
        // SAFETY: remoteSetup never reads context.fileSystem.
        fileSystem: {} as CommandContext["fileSystem"],
      }).pipe(Effect.provide(BunServices.layer)),
    );

    expect(save).toHaveBeenCalledWith({
      url: "https://example.workers.dev/query",
      token: "secret-token",
      stackName: undefined,
      databaseName: undefined,
      apiName: undefined,
    });
    expect(stdout.mock.calls.flat().join("\n")).toContain("--url");
    expect(error.mock.calls.flat().join("\n")).not.toContain(
      "✗ remote setup failed",
    );
  });
});

describe("init with an unreadable keychain", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("fails with the keychain error instead of an unexpected failure", async () => {
    vi.stubEnv("MACHINE_MEMORY_DB_URL", "");
    vi.spyOn(databaseConfig, "loadStoredRemoteCredentials").mockRejectedValue(
      new Error("Secret service is locked"),
    );

    const exit = await Effect.runPromiseExit(
      handleInitCommand({
        flags: new Map([["--remote", true]]),
        positionals: [],
        command: "init",
        outputMode: {
          brief: false,
          jsonMin: false,
          pretty: false,
          quiet: false,
        },
        database: undefined,
        // Neither AGENTS.md nor a local database exists, so first-run setup runs.
        fileSystem: FileSystem.makeNoop({
          exists: () => Effect.succeed(false),
        }),
      }).pipe(Effect.provide(BunServices.layer)),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(failure).toBeInstanceOf(CommandError);
    expect(failure).toMatchObject({
      command: "init",
      message: "Could not read stored remote credentials from the OS keychain.",
    });
    expect(failure).toHaveProperty(
      "hint",
      expect.not.stringContaining("--url"),
    );
  });
});
