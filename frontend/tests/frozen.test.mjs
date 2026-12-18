import { readFile } from "node:fs/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { serializeFrozen, readFrozen } from "../src/frozen.ts";
import { readIG, checkProfiles } from "../src/profiles.ts";
import { demoPolicy, validateOutput } from "../src/profilePolicy.ts";
const graph = {
  nodes: ["input", "ig", "contract", "transform"].map((id) => ({
    id,
    data: { kind: id },
  })),
  edges: [],
};
const bytes = new Uint8Array(
  await readFile(
    new URL("../src/fixtures/hl7.fhir.us.core-6.1.0.tgz", import.meta.url),
  ),
);
const pkg = await readIG(bytes);
const policy = demoPolicy(pkg);
const load = async (file) =>
  JSON.parse(
    await readFile(
      new URL("../../examples/sources/" + file + ".json", import.meta.url),
    ),
  );
test("Frozen snapshot pins rules, mapping and package once without histories or source data", async () => {
  const saved = serializeFrozen(graph, {
    input: { input: "hiddenValue", name: "hiddenValue" },
    ig: { bytes },
    contract: { policy, declare: true },
    transform: {
      pass: false,
      map: "FML",
      history: [{ prompt: "hiddenValue" }],
    },
  });
  assert.ok(!saved.includes("hiddenValue"));
  assert.equal(
    Object.keys(JSON.parse(JSON.parse(saved).body).archives).length,
    1,
  );
  const restored = await readFrozen(graph, saved);
  assert.equal(restored.contract.policy.packages[0].hash, pkg.hash);
  assert.equal(restored.transform.map, "FML");
  assert.equal(restored.contract.declare, true);
  await assert.rejects(readFrozen(graph, saved.replace("FML", "BAD")));
  await assert.rejects(
    readFrozen(
      { ...graph, edges: [{ source: "ig", target: "contract" }] },
      saved,
    ),
  );
});
test("Verified declaration writes only on success and preserves the original", async () => {
  const source = await load("observations-valid");
  const passed = await validateOutput(source, { policy, declare: true });
  assert.ok(passed.report.valid);
  assert.equal(source.entry[0].resource.meta, undefined);
  assert.equal(passed.output.entry[0].resource.meta.profile.length, 2);
  assert.equal(passed.output.meta, undefined);
  const failed = await validateOutput(await load("observations"), {
    policy,
    declare: true,
  });
  assert.equal(failed.report.valid, false);
  assert.equal(failed.output.entry[0].resource.meta, undefined);
});
test("Dropping classification keys cannot bypass IG validation", async () => {
  const data = await load("observations-valid");
  const before = await checkProfiles(data, policy);
  data.entry[0].resource.code.coding[0].code = "other";
  const result = await validateOutput(data, { policy, before });
  assert.ok(!result.report.valid);
  assert.ok(result.profiles.issues.some((i) => i.code === "route-loss"));
});
test("Additional profile in Validate cannot be bypassed by contract success", async () => {
  const source = await load("observations-valid");
  const profile = policy.rules[2].profile;
  const out = await validateOutput(source, { policy, profile, ig: bytes });
  assert.equal(out.profiles.valid, false);
  assert.equal(out.report.valid, false);
  assert.ok(out.profiles.issues.some((i) => i.profiles.includes(profile)));
  assert.equal(out.profiles.baseFailed, 0);
});

test("Northstar lab passes R4 but fails US Core at Observation.category", async () => {
  const input = JSON.parse((await readFile(new URL("../../examples/sources/northstar-routing/observations.ndjson", import.meta.url),"utf8")).split("\n")[0]);
  const profile = "http://hl7.org/fhir/us/core/StructureDefinition/us-core-observation-lab";
  const base = await validateOutput(input);
  assert.equal(base.report.valid, true);
  const checked = await validateOutput(input, {profile, ig: bytes});
  assert.equal(checked.report.valid, false);
  assert.equal(checked.profiles.profileFailed, 1);
  assert.ok(checked.profiles.issues.some(i=>i.path==="Observation.category" && i.profiles.includes(profile)));
});
