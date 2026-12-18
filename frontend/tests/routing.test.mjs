import assert from "node:assert/strict";
import test from "node:test";
import { checkProfiles } from "../src/profiles.ts";

const type = "Patient";
const derived = ["Common", "Detail", "Other", "Fallback"].map((name) => ({
  name,
  type,
  base: "http://hl7.org/fhir/StructureDefinition/Patient",
  url: "https://example.org/" + name,
  required: ["active"],
}));
const rules = derived.map(({ name, url }, i) => ({
  id: name,
  label: name,
  type,
  enabled: true,
  profile: url,
  expression: ["true", "active.exists()", "active = true", "gender.exists()"][
    i
  ],
  group: ["common", "specific", "specific", "fallback"][i],
}));
const rows = [
  { active: true, gender: "unknown" },
  { active: false },
  { gender: "unknown" },
  {},
].map((row) => ({ resourceType: type, ...row }));
test("route counts precede tie breaking and separate common from specialized profiles", async () => {
  for (const mode of ["first", "collect", "unique"]) {
    const result = await checkProfiles(rows, {
      packages: [],
      derived,
      rules,
      mode,
      strict: false,
    });
    assert.deepEqual(result.routing, [
      {
        type,
        total: 4,
        matched: 3,
        unmatched: 1,
        overlap: 1,
        overlapRules: ["Detail", "Other"],
      },
    ]);
    assert.equal(result.conflicts, mode === "unique" ? 1 : 0);
    assert.equal(result.routes[3].matched, 1);
  }
});
