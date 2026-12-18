import { test } from "node:test";
import assert from "node:assert/strict";
import { applyMask, preset } from "../src/mask.ts";

test("no implicit policy, pseudonyms align across links and runs", async () => {
  const resource = {
    resourceType: "Patient",
    id: "source-id",
    name: [{ given: ["secret"], family: "private" }],
    birthDate: "2024-02-01",
    telecom: [{ value: "number" }],
  };
  const input = {
    resourceType: "Bundle",
    entry: [
      { fullUrl: "https://test/Patient/source-id", resource },
      {
        resource: {
          resourceType: "Observation",
          subject: { reference: "Patient/source-id/_history/1" },
          contained: [resource],
          performer: [{ reference: "#source-id" }],
        },
      },
    ],
  };
  assert.equal((await applyMask(input)).output, input);
  const config = preset("pseudonymize", [
    "Patient.name.given",
    "Patient.name.family",
    "Patient.birthDate",
    "Patient.telecom",
  ]);
  const result = await applyMask(input, config);
  assert.deepEqual(result, await applyMask(input, config));
  const [{ resource: p, fullUrl }, { resource: o }] = result.output.entry;
  assert.notEqual(p.id, resource.id);
  assert.equal(fullUrl, "https://test/Patient/" + p.id);
  assert.equal(o.subject.reference, "Patient/" + p.id + "/_history/1");
  assert.equal(o.performer[0].reference, "#" + o.contained[0].id);
  assert.equal(p.birthDate, "2024-02-29");
  assert.match(p.name[0].given[0], /^Demo-/);
  assert.equal(p.telecom, undefined);
  assert.doesNotMatch(
    JSON.stringify(result),
    /source-id|secret|private|number/,
  );
  assert.equal(resource.name[0].family, "private");
  assert.equal(result.report.changed, 13);
});

test("URN links stay valid and align with resource IDs", async () => {
  const id = "a8e021d5-e71a-4ed1-a033-612a312c6407";
  const input = {
    resourceType: "Bundle",
    entry: [
      { fullUrl: "urn:uuid:" + id, resource: { resourceType: "Patient", id } },
      {
        resource: {
          resourceType: "Observation",
          subject: { reference: "urn:uuid:" + id },
        },
      },
    ],
  };
  const {
    output: {
      entry: [entry, obs],
    },
  } = await applyMask(input, preset("minimize", []));
  assert.notEqual(entry.resource.id, id);
  assert.equal(entry.fullUrl, "urn:uuid:" + entry.resource.id);
  assert.equal(obs.resource.subject.reference, entry.fullUrl);
});

test("JSON paths, valid dates and invalid date counts only", async () => {
  const config = preset("pseudonymize", ["JSON.person.dob", "JSON.person.uid"]);
  const { output, report } = await applyMask(
    [
      { person: { dob: "2020", uid: "hidden-x" } },
      { person: { dob: "2023-12-23T12:12:12Z", uid: "hidden-x" } },
    ],
    config,
  );
  assert.equal(output[0].person.dob, undefined);
  assert.equal(output[1].person.dob, "2024-01-20T12:12:12Z");
  assert.equal(output[1].person.uid, output[0].person.uid);
  assert.equal(report.invalidDates, 1);
  assert.equal(report.details.length, 3);
  assert.doesNotMatch(JSON.stringify({ output, report }), /hidden-x|2020/);
});
