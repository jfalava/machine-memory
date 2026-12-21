// `typecheck` maps only this package's .astro files (the `include` in tsconfig.astro.json).
// The .astro components @jfalava/ui-astro ships resolve to this declaration instead of failing
// with TS18140.
declare module "*.astro" {
  import type { AstroComponentFactory } from "astro/runtime/server/index.js";

  const Component: AstroComponentFactory;
  export default Component;
}
