import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { expandFml, resolveConditions } from "../src/conditions.ts";
import { demoPolicy } from "../src/profilePolicy.ts";
import { checkProfiles, readIG } from "../src/profiles.ts";
import { reviewKey } from "../src/reviewKey.ts";
import { transform } from "../src/engine.ts";
import { readFrozen, serializeFrozen } from "../src/frozen.ts";

const bundle = JSON.parse(
  await readFile(
    new URL("../../examples/sources/observations.json", import.meta.url),
  ),
);
const rows = bundle.entry.map((e) => e.resource);
const pkg = await readIG(
  new Uint8Array(
    await readFile(
      new URL("../src/fixtures/hl7.fhir.us.core-6.1.0.tgz", import.meta.url),
    ),
  ),
);
const policy = demoPolicy(pkg);
const fml = `map "http://example.org/StructureMap/Conditional" = "Conditional"
uses "http://hl7.org/fhir/StructureDefinition/Observation" as target
group Conditional(source src, target tgt : Observation) {
  src.status as s -> tgt.status = s;
  src.code as c -> tgt.code = c;
  src where (@condition(IsHeartRate)) -> tgt.id = (src.id);
}`;

test("one condition controls profile selection and FML on five observations", async () => {
  const changed = structuredClone(policy);
  changed.conditions[1].expression = "false";
  for (const [draft, flags] of [
    [policy, [true, true, false, true, false]],
    [changed, Array(5).fill(false)],
  ]) {
    const result = await checkProfiles(bundle, draft);
    const mapped = await transform(rows, fml, undefined, draft);
    assert.deepEqual(
      mapped.map((r) => Object.hasOwn(r, "id")),
      flags,
    );
    assert.equal(result.routes[1].matched, flags.filter(Boolean).length);
  }
  assert.notEqual(reviewKey(bundle, policy), reviewKey(bundle, changed));
});

test("missing, malformed and duplicate names fail closed, literals and comments are preserved", () => {
  for (const token of [
    "@condition(Absent)",
    "@condition(a b)",
    "@condition()",
  ]) {
    assert.throws(() => expandFml(token, policy));
  }
  assert.throws(
    () =>
      expandFml(fml, {
        conditions: [
          {
            name: "IsHeartRate",
            expression: "true)) -> tgt.id = (src.id); src where ((true",
          },
        ],
      }),
    /Expected one/,
  );
  const literals = `'@condition(No)' "@condition(No)" /* @condition(No) */ // @condition(No)`;
  assert.equal(expandFml(literals, policy), literals);
  assert.throws(
    () => resolveConditions({ ...policy, conditions: [] }),
    /Unknown/,
  );
  assert.throws(
    () =>
      resolveConditions({
        ...policy,
        conditions: policy.conditions.concat(policy.conditions),
      }),
    /Duplicate/,
  );
});

test("named conditions survive a frozen round trip", async () => {
  const graph = { nodes: [{ id: "c", data: { kind: "contract" } }], edges: [] };
  const result = await readFrozen(
    graph,
    serializeFrozen(graph, { c: { policy } }),
  );
  assert.deepEqual(result.c.policy.conditions, policy.conditions);
  assert.equal(result.c.policy.rules[1].condition, "IsHeartRate");
  assert.equal(expandFml(fml, result.c.policy), expandFml(fml, policy));
});
