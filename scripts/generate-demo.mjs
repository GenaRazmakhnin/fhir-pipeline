// Deterministic synthetic FHIR R4 data. No external inputs or network access.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const directory = new URL("../examples/sources/", import.meta.url);
const output = new URL("patients-10000.json", directory);
const count = 10_000;
let seed = 0x51f15e;
function random() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 2 ** 32;
}
const pick = (list) => list[Math.floor(random() * list.length)];
const given = [
  "Alex",
  "Sam",
  "Charlie",
  "Robin",
  "Morgan",
  "Jamie",
  "Riley",
  "Jordan",
  "Casey",
  "Taylor",
];
const families = [
  "Patel",
  "Reed",
  "Singh",
  "Silva",
  "Chen",
  "Brown",
  "Davis",
  "Rivera",
  "Miller",
  "Kim",
];
const cities = ["Portland", "Seattle", "Denver", "Madison", "Austin", "Reno"];
const org = "https://example.org";

// Shuffle the exact quota to avoid correlating age coverage with ID or cohort.
const dated = Array.from({ length: count }, (_, i) => i < count / 2);
for (let i = count - 1; i > 0; i--) {
  const j = Math.floor(random() * (i + 1));
  [dated[i], dated[j]] = [dated[j], dated[i]];
}

function patient(index) {
  const id = "demo-" + String(index + 1).padStart(5, "0");
  const resource = {
    resourceType: "Patient",
    id,
    identifier: [{ system: org + "/mrn", value: id }],
    name: [{ use: "official", family: pick(families), given: [pick(given)] }],
  };
  if (random() < 0.93) resource.active = random() < 0.88;
  if (random() < 0.96)
    resource.gender = random() < 0.03 ? "unknown" : pick(["female", "male"]);
  if (dated[index]) {
    const day = Math.floor(random() * 30000);
    resource.birthDate = new Date(Date.UTC(1940, 0, day + 1))
      .toISOString()
      .slice(0, 10);
  }
  if (random() < [0.95, 0.15, 0.5, 0.92][Math.floor(index / 2500)]) {
    resource.telecom = [
      { system: "email", value: id + "@example.org", use: "home" },
    ];
  }
  if (random() < [0.3, 0.56, 0.92, 0.82][Math.floor(index / 2500)]) {
    resource.address = [{ city: pick(cities), country: "US", use: "home" }];
    if (random() < 0.55)
      resource.address[0].line = [index + 1 + " Example Street"];
  }
  if (random() < 0.34) resource.deceasedBoolean = random() < 0.025;
  if (random() < 0.23) resource.multipleBirthBoolean = random() < 0.035;
  if (random() < 0.44)
    resource.maritalStatus = { text: pick(["Single", "Married", "Divorced"]) };
  if (random() < 0.32) {
    resource.communication = [
      {
        language: { text: pick(["English", "Spanish", "French"]) },
        preferred: true,
      },
    ];
  }
  if (random() < 0.84)
    resource.managingOrganization = {
      display: pick(["North Clinic", "Lake Clinic", "Central Clinic"]),
    };
  return { fullUrl: org + "/fhir/Patient/" + id, resource };
}

const entry = Array.from({ length: count }, (_, i) => patient(i));
const data = JSON.stringify({
  resourceType: "Bundle",
  type: "collection",
  entry,
});
assert.equal(new Set(entry.map((e) => e.fullUrl)).size, count);
assert.equal(entry.filter((e) => !e.resource.birthDate).length, count / 2);
assert.ok(entry.some((e) => e.resource.active === false));
assert.ok(Buffer.byteLength(data) < 10 * 1024 ** 2);
mkdirSync(directory, { recursive: true });
writeFileSync(output, data);
console.log(fileURLToPath(output), Buffer.byteLength(data), "bytes");

// A second snapshot with the same cohort size for comparing percentage points.
const baseline = JSON.parse(data);
let toAdd = 3000;
for (const item of baseline.entry) {
  if (random() < 0.4) delete item.resource.address;
  if (random() < 0.33) delete item.resource.active;
  if (random() < 0.62)
    item.resource.telecom = [
      {
        system: "email",
        value: item.resource.id + "@example.org",
        use: "home",
      },
    ];
  if (item.resource.birthDate || !toAdd) continue;
  item.resource.birthDate = new Date(Math.floor(random() * 30000) * 86400000)
    .toISOString()
    .slice(0, 10);
  toAdd--;
}
assert.equal(baseline.entry.filter((e) => e.resource.birthDate).length, 8000);
writeFileSync(
  new URL("patients-baseline.json", directory),
  JSON.stringify(baseline),
);
