import {
  createProgress,
  progressContext,
} from "@jfalava/ui-effect-cli/progress";
import type { Progress } from "@jfalava/ui-effect-cli/progress";
import { Style } from "@jfalava/ui-effect-cli/style";
import type { Ui } from "@jfalava/ui-effect-cli/style";
import { Effect } from "effect";

import { VERSION } from "../../constants";
import { jsonNumber, jsonString } from "../../json";
import type { JsonObject, JsonValue } from "../../json";
import { upgrade } from "../../upgrade";
import type { UpgradeProgress } from "../../upgrade";
import { usesAscii, writeLines } from "./ui";

function versionText(value: JsonValue): string {
  return `v${jsonString(value) ?? jsonNumber(value)?.toString() ?? "?"}`;
}

function resultLines(ui: Ui, result: JsonObject): string[] {
  if (result.message === "Already up to date") {
    return ["", ui.success(ui.heading("machine-memory is up to date")), ""];
  }
  const arrow = usesAscii(ui) ? "->" : "→";
  return [
    "",
    ui.success(ui.heading("machine-memory upgraded successfully")),
    `  ${ui.muted("Version")}  ${ui.key(versionText(result.from))} ${ui.muted(arrow)} ${ui.colors.green(versionText(result.to))}`,
    "",
  ];
}

/**
 * Each phase is a live activity line on stderr; the release found stays on
 * stdout. Without a terminal, each phase prints its title once.
 */
export const handleUpgrade = Effect.gen(function* () {
  const ui = yield* Style;
  const context = yield* progressContext;
  yield* writeLines([
    "",
    ui.heading("machine-memory upgrade"),
    `${ui.muted("Current")}  ${ui.key(`v${VERSION}`)}`,
    "",
  ]);

  let activity: Progress | undefined;
  const phase = (title: string | undefined) => {
    activity?.finish();
    activity = undefined;
    if (title !== undefined) {
      activity = createProgress(title, undefined, context);
      activity.detail("");
    }
  };
  const onProgress = (progress: UpgradeProgress) => {
    switch (progress.phase) {
      case "checking":
        phase("Checking for the latest release");
        return;
      case "found":
        phase(undefined);
        context.output.write(
          `  ${
            progress.updateAvailable
              ? ui.success(
                  `Found ${ui.key(`v${progress.latestVersion}`)} ${ui.muted(`(current v${progress.currentVersion})`)}`,
                )
              : ui.success(
                  `Already on the latest version ${ui.key(`v${progress.currentVersion}`)}`,
                )
          }\n`,
        );
        return;
      case "downloading":
        phase(`Downloading ${progress.assetName}`);
        return;
      case "installing":
        phase("Installing the new version");
        return;
    }
  };

  const result = yield* upgrade({ onProgress }).pipe(
    Effect.ensuring(Effect.sync(() => phase(undefined))),
  );
  yield* writeLines(resultLines(ui, result));
});
