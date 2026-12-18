import test from "node:test";
import assert from "node:assert/strict";
import { proposal, grouped, delta } from "../src/audit.ts";
const decision = {
  source: "person.dob",
  target: "Patient.birthDate",
  reason: "Use the date rather than the surname",
  action: "change",
  needed: "",
};
test("requires explained FML and respects unresolved requirements", () => {
  const draft = { map: 'map "url" = "Patient"', decisions: [decision] };
  assert.equal(proposal(JSON.stringify(draft)).blocked, false);
  assert.equal(
    proposal(
      JSON.stringify({
        ...draft,
        decisions: [
          { ...decision, action: "needs_input", needed: "Correct source date" },
        ],
      }),
    ).blocked,
    true,
  );
  assert.throws(() => proposal(JSON.stringify({ ...draft, decisions: [] })));
  assert.throws(() =>
    proposal(
      JSON.stringify({
        ...draft,
        decisions: [{ ...decision, action: "keep" }],
      }),
    ),
  );
  assert.throws(() =>
    proposal(
      JSON.stringify({
        ...draft,
        decisions: [{ ...decision, action: "needs_input" }],
      }),
    ),
  );
  assert.throws(() => proposal(draft.map));
});
test("reports disappeared, persistent and new groups without matching individual identities", () => {
  const issue = (index, key) => ({
    path: "$.entry[" + index + "].resource." + key,
    severity: "error",
    message: "Invalid",
    hint: "Check",
  });
  const before = {
    issues: [issue(0, "birthDate"), issue(2, "birthDate"), issue(1, "gender")],
  };
  const after = { issues: [issue(1, "birthDate"), issue(4, "id")] };
  assert.equal(grouped(before)[0].count, 2);
  assert.deepEqual(
    delta(before, after).map((r) => [r.path, r.before, r.after]),
    [
      ["$.entry[].resource.birthDate", 2, 1],
      ["$.entry[].resource.gender", 1, 0],
      ["$.entry[].resource.id", 0, 1],
    ],
  );
});
test("format assertions use every populated row without exposing literals", async () => {
  const { formatHints } = await import("../src/engine.ts");
  const rows = [
    { person: { dob: "2000-02-29", gender: "female", given: "secret" } },
    { person: { dob: null, gender: "unknown" } },
  ];
  assert.deepEqual(formatHints(rows), [
    "$[].person.dob · all observed values match FHIR date",
    "$[].person.gender · all observed values match FHIR R4 AdministrativeGender code syntax",
  ]);
  assert.deepEqual(
    formatHints([
      ...rows,
      { person: { dob: "2001-02-29", gender: "local-code" } },
      ...rows,
    ]),
    [],
  );
});
