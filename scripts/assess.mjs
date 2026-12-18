import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import init from "@octofhir/wasm-r4";
import { assess } from "../frontend/src/assessment.ts";
import { reportPdf } from "../frontend/src/assessmentPdf.ts";
const load = (specifier) => readFile(new URL(import.meta.resolve(specifier)));
await init({
  module_or_path: await load("@octofhir/wasm-r4/octofhir_wasm_bg.wasm"),
});
const report = await assess(async (path) => {
  const res = await fetch("http://127.0.0.1:3000/api/" + path);
  if (!res.ok) throw new Error("Source API failed with HTTP " + res.status);
  return res.json();
});
const pdf = await reportPdf(
  report,
  await load("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"),
);
const directory = new URL("../output/pdf/", import.meta.url);
await mkdir(directory, { recursive: true });
const output = new URL("source-quality.pdf", directory);
await writeFile(output, pdf);
console.log(fileURLToPath(output));
