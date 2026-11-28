import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { agentsMdContent } from "../../cli/src/cli/commands/agents-md-content.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const payload = Buffer.from(agentsMdContent("mcp")).toString("base64");
const wrappedPayload = `${payload.match(/.{1,76}/g)?.join("\n") ?? ""}\n`;
// `--check` verifies the installers are in sync without writing them.
const checkOnly = process.argv.includes("--check");
const stale: string[] = [];

function splicePayload(
  filePath: string,
  openMarker: string,
  closeMarker: string,
): void {
  const content = readFileSync(filePath, "utf8");
  const start = content.indexOf(openMarker);
  if (start < 0) {
    throw new Error(`MCP installer open marker not found in ${filePath}`);
  }
  const payloadStart = start + openMarker.length;
  const end = content.indexOf(closeMarker, payloadStart);
  if (end < 0) {
    throw new Error(`MCP installer close marker not found in ${filePath}`);
  }
  const synced =
    content.slice(0, payloadStart) + wrappedPayload + content.slice(end);
  if (synced === content) {
    return;
  }
  if (checkOnly) {
    stale.push(filePath);
    return;
  }
  writeFileSync(filePath, synced, "utf8");
}

splicePayload(
  resolve(root, "docs/public/init-mcp"),
  "MEMORY_BLOCK_B64=\"$(cat <<'MM_B64'\n",
  '\nMM_B64\n)"',
);
splicePayload(
  resolve(root, "docs/public/init-mcp.ps1"),
  "$memoryBlockB64 = @'\n",
  "\n'@",
);

if (stale.length > 0) {
  console.error(
    `MCP installer payload is stale in ${stale.join(", ")}. Run \`bun run sync:mcp\` in docs/.`,
  );
  process.exit(1);
}
