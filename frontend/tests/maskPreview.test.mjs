import { test } from "node:test";
import assert from "node:assert/strict";
import { completeness } from "../src/completeness.ts";
import { maskGroups, previewMask } from "../src/maskPreview.ts";
import { preset } from "../src/mask.ts";

test("mask playground uses invented data, linked tokens and real transformations", async () => {
  const groups = maskGroups(
    completeness([
      {
        resourceType: "Patient",
        id: "secret",
        birthDate: "1971-12-18",
        name: [{ given: ["private"] }],
        address: [{ city: "sensitive" }],
      },
      { resourceType: "Observation", subject: { reference: "Patient/secret" } },
    ])
  );
  const config = preset(
    "pseudonymize",
    groups.flatMap((g) => g.fields.map((f) => g.type + "." + f.path))
  );
  const [obs, patient] = await Promise.all(
    groups.map((g) => previewMask(g, config))
  );
  assert.equal(patient.get("birthDate").after, "2000-02-12");
  assert.match(patient.get("name.given").after, /^Demo-/);
  assert.equal(patient.get("address.city").after, undefined);
  assert.equal(
    obs.get("subject.reference").after,
    "Patient/" + patient.get("id").after
  );
  assert.doesNotMatch(
    JSON.stringify([...patient, ...obs]),
    /secret|private|1971|sensitive/
  );
});
test("snapshot array paths follow the policy engine and arbitrary keys cannot modify prototypes", async () => {
  const [group] = maskGroups([
    {
      type: "JSON",
      fields: ["a", "a[]", "a[].email", "__proto__.masked", "a\\.b"].map(
        (path) => ({ path, present: 1 })
      ),
    },
  ]);
  assert.equal(group.fields.length, 3);
  const out = await previewMask(group, preset("minimize", ["JSON.a.email"]));
  assert.equal(out.get("a.email").after, undefined);
  assert.equal({}.masked, undefined);
});
