import { Schema } from "effect";

import { CommandError, commandError } from "../effect/errors";

export function commandErrorForRender(
  command: string,
  error: Error,
): CommandError {
  if (Schema.is(CommandError)(error)) {
    if (error.command === command) {
      return error;
    }
    return commandError(command, error.message, error.cause, error.hint);
  }
  return commandError(command, error.message);
}

export function storedRemoteCredentialsError(
  cause: unknown,
  command: string,
): CommandError {
  const causeMessage = cause instanceof Error ? cause.message : "";
  if (causeMessage.includes("Stored remote credentials are invalid")) {
    return commandError(
      command,
      "Stored remote credentials are invalid.",
      cause,
      "Set MACHINE_MEMORY_DB_URL and MACHINE_MEMORY_API_TOKEN, or overwrite them with machine-memory remote setup --url <worker-url> --token <worker-token>.",
    );
  }
  return commandError(
    command,
    "Could not read stored remote credentials from the OS keychain.",
    cause,
    // init takes no --url or --token; it reads the environment variables.
    command === "init"
      ? "Unlock the OS keychain, or set MACHINE_MEMORY_DB_URL and MACHINE_MEMORY_API_TOKEN, then rerun init."
      : "Unlock the OS keychain, pass --url and --token, or set MACHINE_MEMORY_DB_URL and MACHINE_MEMORY_API_TOKEN.",
  );
}
