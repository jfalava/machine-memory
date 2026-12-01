/**
 * The only way into src/cli/human from the rest of the CLI. Those modules
 * import the terminal UI, so each loads on first use and JSON output never
 * evaluates them. Keep this file to import() calls.
 */
export const loadHuman = {
  session: () => import("./human/session"),
  init: () => import("./human/init"),
  localExport: () => import("./human/local-export"),
  remote: () => import("./human/remote"),
  upgrade: () => import("./human/upgrade"),
};
