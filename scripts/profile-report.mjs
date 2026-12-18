// Run from the repository root with a trusted local JSON file and an optional exported rule set.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { profilePdf } from "../frontend/src/profilePdf.ts";
import { checkProfiles, readIG } from "../frontend/src/profiles.ts";
import { demoPolicy } from "../frontend/src/profilePolicy.ts";
import { manifest, resolvePolicy } from "./profile-tools.mjs";
const [file = "examples/sources/observations.json", config] =
  process.argv.slice(2);
const policy = config
  ? await resolvePolicy(
      manifest.parse(JSON.parse(await readFile(config, "utf8"))),
    )
  : demoPolicy(
      await readIG(
        new Uint8Array(
          await readFile("frontend/src/fixtures/hl7.fhir.us.core-6.1.0.tgz"),
        ),
      ),
    );
const result = await checkProfiles(
  JSON.parse(await readFile(file, "utf8")),
  policy,
);
const pdf = await profilePdf(
  result,
  await readFile(
    new URL(import.meta.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf")),
  ),
);
await mkdir("output/pdf", { recursive: true });
await writeFile("output/pdf/profile-validation.pdf", pdf);
const {
  valid,
  checked,
  baseFailed,
  profileFailed,
  assignments,
  conflicts,
  unmatched,
} = result;
console.log({
  valid,
  checked,
  baseFailed,
  profileFailed,
  assignments,
  conflicts,
  unmatched,
});
console.log("output/pdf/profile-validation.pdf");
