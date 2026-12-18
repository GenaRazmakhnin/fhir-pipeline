// One-shot WASM worker. Rust owns the MCP transport, credentials and lifetime.
import { readFile } from "node:fs/promises";
import { z } from "zod";
import init from "@octofhir/wasm-r4";
import { broadcastTool } from "./broadcast.mjs";
import { decision } from "./decision.mjs";

let execute;
broadcastTool((_, __, schema, run) => {
  execute = (args) => run(z.object(schema).parse(args));
}, decision);
let input = "";
for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
await init({
  module_or_path: await readFile(
    new URL(import.meta.resolve("@octofhir/wasm-r4/octofhir_wasm_bg.wasm"))
  ),
});
process.stdout.write(JSON.stringify(await execute(JSON.parse(input))));
