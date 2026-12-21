import { defineConfig } from "oxfmt";

import { fmtBase, skippedDocs } from "../oxfmt.config.ts";

export default defineConfig({
  ...fmtBase,
  // `.astro` files format through the optional @astrojs/compiler-rs peer.
  astro: true,
  ignorePatterns: ["*.md", ...skippedDocs],
});
