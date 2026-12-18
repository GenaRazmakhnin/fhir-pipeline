// Deterministic, entirely synthetic hospital handoff. No production inputs.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
const root = new URL("../examples/sources/northstar/", import.meta.url);
const rows = (n, fn) => Array.from({ length: n }, (_, i) => fn(i + 1));
const id = (i) => "NS" + String(i).padStart(5, "0");
const day = (i) => "2026-11-" + String(1 + (i % 30)).padStart(2, "0");
function write(path, data) {
  const file = new URL(path, root);
  mkdirSync(new URL(".", file), { recursive: true });
  writeFileSync(file, data);
}
const json = (path, data) => write(path, JSON.stringify(data) + "\n");
const lines = (path, data) =>
  write(path, data.map((x) => JSON.stringify(x)).join("\n") + "\n");
function table(path, columns, data) {
  const sep = path.endsWith("tsv") ? "\t" : ",";
  write(path, [columns, ...data].map((row) => row.join(sep)).join("\n") + "\n");
}
const bundle = (path, data) =>
  json(path, {
    resourceType: "Bundle",
    type: "collection",
    entry: data.map((resource) => ({ resource })),
  });
const ref = (i) => ({ reference: "Patient/" + id(i) });
for (let batch = 0; batch < 4; batch++) {
  const site = ["north", "south", "central", "west"][batch];
  const people = rows(250, (j) => {
    const i = batch * 250 + j;
    return {
      resourceType: "Patient",
      id: id(i),
      active: true,
      name: [{ family: "Example" + i, given: ["Test"] }],
      gender: batch === 2 && j % 25 === 0 ? "F" : i % 2 ? "female" : "male",
      birthDate:
        j % 2 === 0
          ? undefined
          : batch === 1 && j % 5 === 1
          ? "19/03/1984"
          : "1984-03-19",
    };
  });
  bundle("ehr/patients-" + site + ".json", people);
  lines(
    "ehr/visits-" + site + ".ndjson",
    people.slice(0, 80).map(({ id: pid }, i) => ({
      resourceType: "Encounter",
      id: "v-" + pid,
      status: batch === 3 && i % 10 === 0 ? undefined : "finished",
      class: {
        system: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
        code: "AMB",
      },
      subject: { reference: "https://northstar.example/fhir/Patient/" + pid },
      period: { start: day(i) },
    }))
  );
  lines(
    "lab/results-" + site + ".ndjson",
    rows(180, (j) => ({
      resourceType: "Observation",
      id: "o-" + id(batch * 250 + j),
      status: "final",
      code:
        batch === 0 && j % 6 === 0
          ? undefined
          : { coding: [{ system: "http://loinc.org", code: "718-7" }] },
      subject:
        batch === 3 && j % 12 === 0
          ? ref(9000 + j)
          : {
              reference:
                "https://northstar.example/fhir/Patient/" + id(batch * 250 + j),
            },
      effectiveDateTime: day(j),
      valueQuantity: { value: (110 + (j % 40)) / 10, unit: "g/dL" },
    }))
  );
  table(
    "billing/claims-" + site + ".csv",
    ["claim_id", "member", "service_date", "payer", "amount", "currency"],
    rows(135, (j) => [
      "C" + site + j,
      id(batch * 250 + j),
      day(j),
      j % 9 ? "PLAN-A" : "",
      100 + j,
      "USD",
    ])
  );
}
bundle(
  "ehr/practitioners.json",
  rows(32, (i) => ({
    resourceType: "Practitioner",
    id: "pr-" + i,
    active: true,
    name: [{ family: "Clinician" + i }],
  }))
);
bundle(
  "ehr/facilities.json",
  rows(6, (i) => ({
    resourceType: "Organization",
    id: "org-" + i,
    name: "Demo clinic " + i,
  }))
);
lines(
  "ehr/diagnoses.ndjson",
  rows(120, (i) => ({
    resourceType: "Condition",
    id: "dx-" + i,
    subject: { reference: "https://northstar.example/fhir/Patient/" + id(i) },
    code: { text: "Synthetic condition " + (i % 3) },
  }))
);
json("lab/catalog.json", {
  assays: rows(45, (i) => ({
    assay_id: i,
    unit: i % 3 ? "mg/L" : null,
    display: "Demo test " + i,
  })),
  instruments: rows(8, (i) => ({ instrument: i, enabled: true })),
});
table(
  "lab/rejected.tsv",
  ["accession", "test", "reason"],
  rows(27, (i) => [id(i), "CBC", i % 3 ? "volume" : "transport"])
);
for (let week = 1; week <= 4; week++) {
  const items = rows(90, (i) => ({
    patient_id: id(i),
    visit_id: "Q" + week + "-" + i,
    department: i % 2 ? "IM" : "PED",
    scheduled: day(week * 6 + (i % 6)),
    duration: week === 2 && i % 5 === 0 ? "30 min" : 30,
    contact: { consent: i % 3 === 0 },
  }));
  lines(
    "scheduling/week-" + week + ".jsonl",
    week === 3 ? [...items, ...items.slice(0, 9)] : items
  );
  table(
    "pharmacy/dispenses-" + week + ".tsv",
    ["rx", "patient", "product", "quantity", "issued"],
    rows(75, (i) => [
      "rx-" + week + "-" + i,
      id(i),
      i % 2 ? "FORM-1" : "FORM-2",
      i % 10 ? 30 : "",
      day(i),
    ])
  );
}
json(
  "pharmacy/formulary.json",
  rows(24, (i) => ({
    sku: "FORM-" + i,
    label: "Demo product " + i,
    available: i % 4 !== 0,
  }))
);
table(
  "billing/denials.csv",
  ["claim", "reason", "amount"],
  rows(40, (i) => ["Cnorth" + i, i % 2 ? "eligibility" : "review", 100 + i])
);
write(
  "billing/denials-copy.csv",
  readFileSync(new URL("billing/denials.csv", root))
);
lines("interfaces/retry-queue.jsonl", [
  { resourceType: "Patient", id: "retry-1" },
  { event: "ADT", sequence: 57 },
  { event: "ACK", sequence: 58 },
]);
// Deliberately incomplete transfer and empty export for intake triage.
write("interfaces/partial.jsonl", '{"sequence":1}\n{"sequence":');
write("interfaces/outbox.csv", "");
