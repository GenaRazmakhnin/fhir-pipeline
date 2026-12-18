// Private stdio channel. Only aggregate reports go back to the API.
import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
import init from "@octofhir/wasm-r4";
import { parse } from "../frontend/src/localSources.ts";
import { assessFile } from "../frontend/src/assessment.ts";
await init({
  module_or_path: await readFile(
    new URL(import.meta.resolve("@octofhir/wasm-r4/octofhir_wasm_bg.wasm"))
  ),
});
for await (const line of createInterface({ input: process.stdin })) {
  const { path, content } = JSON.parse(line);
  const file = new File([Buffer.from(content, "base64")], path);
  let report;
  try {
    const input = await parse(file, path);
    report = await assessFile(path, file.size, input);
  } catch {
    report = { problem: "Cannot parse or analyze input" };
  }
  process.stdout.write(JSON.stringify(report) + "\n");
}
