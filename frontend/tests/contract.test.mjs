import assert from "node:assert/strict";
import test from "node:test";
import {
  applyContract,
  createContract,
  changeRule,
  makeRule,
} from "../src/contract.ts";
import { completeness } from "../src/completeness.ts";

test("unlocked inputs pass by reference, locked shapes drop drift and count each nested path once per record", () => {
  const source = [{ id: 1, a: [{ b: false }, { b: 0 }] }];
  assert.equal(applyContract(source).output, source);
  const config = createContract(source);
  const { output, report } = applyContract(
    [
      {
        id: 1,
        a: [
          { b: false, c: "secret" },
          { b: 0, c: "secret" },
        ],
      },
    ],
    config,
  );
  assert.deepEqual(output, source);
  assert.equal(report.excluded, 1);
  assert.equal(report.warnings, 1);
  assert.ok(!JSON.stringify([report, config]).includes("secret"));
});
test("required paths treat zero and false as present, empty arrays and whitespace as absent", () => {
  const source = [
    { a: [{ b: false }] },
    { a: [{ b: 0 }] },
    { a: [{ b: " " }] },
    { a: [] },
    {},
  ];
  const config = createContract(source);
  config.rules[0] = changeRule(config.rules[0], "a.b", "required", true);
  assert.equal(applyContract(source, config).report.violations, 3);
  config.rules[0] = changeRule(config.rules[0], "a", "pass", false);
  assert.deepEqual(config.rules[0].required, []);
  assert.deepEqual(applyContract(source, config).output, [{}, {}, {}, {}, {}]);
});
test("collection resource policies preserve envelope, lock actual keys, and exclude new Patient fields", () => {
  const p = { resourceType: "Patient", id: "42" };
  const b = {
    resourceType: "Bundle",
    type: "collection",
    entry: [{ fullUrl: "abc", resource: p }],
  };
  const config = createContract(b);
  const { output, report } = applyContract(
    {
      ...b,
      entry: [
        { fullUrl: "abc", resource: { ...p, birthDate: "secret" } },
        { resource: { resourceType: "Observation" } },
      ],
    },
    config,
  );
  assert.equal(report.warnings, 2);
  assert.deepEqual(output, b);
  const tx = { ...b, type: "transaction" };
  config.rules.find((r) => r.type === "Patient").enabled = false;
  assert.equal(applyContract(tx, config).report.violations, 1);
});
test("strict coverage presets and required profile paths", () => {
  const source = Array.from({ length: 20 }, (_, i) => ({
    always: i,
    ...(i < 18 && { x: 1 }),
    ...(i < 19 && { y: 1 }),
  }));
  const [group] = completeness(source);
  assert.deepEqual(makeRule(group, "Above 90%").pass, ["always", "y"]);
  assert.deepEqual(makeRule(group, "100% filled").pass, ["always"]);
  const rule = makeRule(group, "IG required", ["missing"]);
  assert.equal(applyContract(source, { rules: [rule] }).report.violations, 20);
});

test("requiring a previously excluded object restores its known descendants", () => {
  const input = [{ name: [{ family: "synthetic" }] }, {}];
  const rule = changeRule(
    makeRule(completeness(input)[0], "100% filled"),
    "name",
    "required",
    true,
  );
  const result = applyContract(input, { rules: [rule] });
  assert.deepEqual(result.output, input);
  assert.equal(result.report.violations, 1);
});
