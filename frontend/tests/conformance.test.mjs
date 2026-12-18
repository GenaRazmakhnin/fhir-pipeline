import assert from "node:assert/strict";
import test from "node:test";
import { metrics, breakdown, retention } from "../src/conformance.ts";

test("counts repeated leaves once, without discarding false or zero", () => {
  const patient = {
    resourceType: "Patient",
    active: false,
    name: [{ given: ["secret", "alias"] }, { given: ["another"] }],
    multipleBirthInteger: 0,
    birthDate: " ",
  };
  const group = metrics(patient).groups.get("Patient");
  assert.deepEqual(
    [...group.fields],
    [
      ["active", 1],
      ["name.given", 1],
      ["multipleBirthInteger", 1],
    ],
  );
  assert.equal(retention([patient, patient], patient), 50);
  assert.equal(retention({ person: {} }, patient), null);
});
test("separates exact local targets, missing references and external targets", () => {
  const value = {
    resourceType: "Bundle",
    entry: [
      {
        fullUrl: "urn:uuid:private",
        resource: { resourceType: "Patient", id: "private" },
      },
      {
        resource: {
          resourceType: "Observation",
          contained: [{ resourceType: "Patient", id: "contained" }],
          performer: [
            "Patient/private",
            "urn:uuid:private",
            "#contained",
            "Patient/unknown",
            "https://external/private",
          ].map((reference) => ({ reference })),
        },
      },
    ],
  };
  const m = metrics(value);
  assert.deepEqual([m.local, m.missing, m.external], [3, 1, 1]);
  const findings = breakdown(m, []);
  assert.equal(findings[0].type, "Observation");
  assert.equal(findings[0].path, "performer.reference");
  assert.ok(!JSON.stringify(findings).includes("private"));
});

test("aggregates real R4 findings under the Bundle entry's resource type without exposing values", async () => {
  const { readFileSync } = await import("node:fs");
  const { default: init } = await import("@octofhir/wasm-r4");
  const { validate } = await import("../src/engine.ts");
  await init({
    module_or_path: readFileSync(
      new URL(import.meta.resolve("@octofhir/wasm-r4/octofhir_wasm_bg.wasm")),
    ),
  });
  const input = {
    resourceType: "Bundle",
    type: "collection",
    entry: Array.from({ length: 2 }, () => ({
      resource: { resourceType: "Observation", status: "final", id: "secret" },
    })),
  };
  const report = await validate(input);
  const rows = breakdown(metrics(input), report.issues);
  assert.equal(
    rows.find((i) => i.type === "Observation" && i.path === "code")?.count,
    2,
  );
  assert.ok(!JSON.stringify(rows).includes("secret"));
});
