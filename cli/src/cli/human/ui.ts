import { writeOutput } from "@jfalava/ui-effect-cli/output";
import {
  glyphSetConfig,
  glyphSets,
  makeUi,
} from "@jfalava/ui-effect-cli/style";
import type { Ui } from "@jfalava/ui-effect-cli/style";
import { Config, Effect } from "effect";

/**
 * --ascii selects ASCII glyphs, so tools that need 7-bit output get plain
 * `+-|` tables instead of escaped box drawing. Otherwise MACHINE_MEMORY_GLYPHS
 * (nerd, unicode or ascii) picks the set, and unicode, the CLI's original look,
 * is the default. An unknown name falls back to unicode rather than failing a
 * command over its looks.
 */
export const humanUi = Effect.fnUntraced(function* (ascii: boolean) {
  if (ascii) {
    return makeUi({ glyphs: "ascii" });
  }
  const glyphs = yield* glyphSetConfig("MACHINE_MEMORY_GLYPHS").pipe(
    Config.orElse(() => Config.succeed("unicode" as const)),
  );
  return makeUi({ glyphs });
});

/** The glyph sets carry no arrow or quotes; ASCII output spells them out. */
export function usesAscii(ui: Ui): boolean {
  return ui.glyphs === glyphSets.ascii;
}

/** Retained lines on stdout, through the invocation's terminal output. */
export function writeLines(lines: readonly string[]) {
  return writeOutput(`${lines.join("\n")}\n`);
}
