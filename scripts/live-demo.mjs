// Reproducible, preview-only demo using the same tools as an external MCP host.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
const client = new Client({ name: "pipeline-live-demo", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: fileURLToPath(new URL("../backend/target/debug/fhir-pipeline-api", import.meta.url)),
    args: ["mcp"],
  })
);
async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw Error("MCP call failed: " + name);
  return JSON.parse(r.content[0].text);
}
try {
  const { code } = await call("open_live");
  console.log("Open /?profiles&live and pair with code", code);
  const deadline = Date.now() + 300000;
  let state;
  do {
    await sleep(1000);
    state = await call("inspect_live");
  } while (
    Date.now() < deadline &&
    ["pair_tab_first", "busy"].includes(state.error)
  );
  if (state.error) throw Error(state.error);
  console.log("Current draft", state);
  for (const [mode, reverse] of [
    ["first", false],
    ["first", true],
    ["collect", false],
    ["unique", false],
  ]) {
    await sleep(1600);
    state = await call("preview_live", { rev: state.rev, mode, reverse });
    if (state.error) throw Error(state.error);
    console.log("Preview", state);
  }
} finally {
  await client.close();
}
