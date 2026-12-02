import type { Ui } from "@jfalava/ui-effect-cli/style";

import type { CommandError } from "../../effect/errors";
import { storedRemoteCredentialsError } from "../human-error";

/** The failure headline and message go to stderr; the hint, the next step, to stdout. */
export function humanCommandFailureOutput(error: CommandError, ui: Ui) {
  return {
    stderr: [
      "",
      ui.failed(`${error.command} failed`),
      `  ${String(error.message)}`,
      "",
    ],
    stdout: error.hint ? [ui.hint(error.hint), ""] : [],
  };
}

/** A failure of upgrade, or of any command with --pretty, on stderr. */
export function failureLines(title: string, message: string, ui: Ui): string[] {
  return ["", ui.failed(title), `  ${message}`, ""];
}

export function storedRemoteCredentialsWarningLines(
  cause: unknown,
  ui: Ui,
): string[] {
  const error = storedRemoteCredentialsError(cause, "remote setup");
  const lines = [`  ${ui.muted(error.message)}`];
  if (error.hint) {
    lines.push(ui.hint(error.hint));
  }
  lines.push("");
  return lines;
}
