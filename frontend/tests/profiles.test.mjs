import assert from "node:assert/strict";
import test from "node:test";
import { checkProfiles, readIG } from "../src/profiles.ts";

const type = "Observation";
const base = "http://hl7.org/fhir/StructureDefinition/Observation";
const url = "https://example.org/BasicObs";
const child = "https://example.org/LocalObs";
const derived = [
  { url, name: "BasicObs", type, base, required: ["subject"] },
  { url: child, name: "LocalObs", type, base: url, required: ["performer"] },
];
const row = {
  resourceType: type,
  status: "final",
  code: { coding: [{ system: "http://loinc.org", code: "8867-4" }] },
  valueString: "privateValue",
};
const rule = (
  id,
  group = "specific",
  expression = "true",
  profile = child
) => ({ id, label: id, group, expression, profile, type, enabled: true });
const policy = {
  packages: [],
  derived,
  rules: [rule("general", "common", "", url), rule("detail")],
  mode: "unique",
  strict: true,
};

test("base and profile failures counted independently with provenance and no values", async () => {
  const bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [{ resource: row }, { resource: { ...row, status: undefined } }],
  };
  delete bundle.entry[1].resource.status;
  const assigned = [];
  const out = await checkProfiles(bundle, policy, (obj, canonical) =>
    assigned.push([obj, canonical])
  );
  assert.deepEqual(
    [
      out.valid,
      out.checked,
      out.baseFailed,
      out.profileFailed,
      out.assignments,
    ],
    [false, 3, 1, 2, 4]
  );
  assert.deepEqual(
    out.blocks.map((b) => [b.kind, b.checked, b.failed]),
    [
      ["base", 3, 1],
      ["guide", 2, 2],
      ["routing", 2, 0],
    ]
  );
  const [baseBlock, guideBlock] = out.blocks;
  assert.deepEqual(baseBlock.issues[0].profiles, ["R4"]);
  assert.equal(
    guideBlock.issues.find((i) => i.path === "Observation.subject").count,
    2
  );
  assert.deepEqual(
    guideBlock.issues.find((i) => i.path === "Observation.status").profiles,
    [url, child]
  );
  assert.equal(assigned[0][0], row);
  assert.equal(assigned[0][1], url);
  const issue = (p) => out.issues.find((x) => x.path === "Observation." + p);
  assert.deepEqual(issue("subject").profiles, [url, child]);
  assert.equal(issue("subject").count, 2);
  assert.equal(issue("status").count, 1);
  assert.deepEqual(issue("status").profiles, ["R4", url, child]);
  assert.equal(issue("performer").count, 2);
  assert.equal(row.meta, undefined);
  assert.ok(!JSON.stringify(out).includes("privateValue"));
});

test("one coding must match both system and code, fallback only on a miss", async () => {
  const expr =
    "code.coding.where(system='http://loinc.org' and code='8867-4').exists()";
  const split = {
    ...row,
    code: {
      coding: [
        { system: "http://loinc.org", code: "other" },
        { system: "urn:local", code: "8867-4" },
      ],
    },
  };
  const rules = [
    rule("A", "specific", expr),
    rule("B", "fallback", "true", url),
  ];
  const result = await checkProfiles([row, split], { ...policy, rules });
  assert.deepEqual(
    result.routes.map((r) => r.assigned),
    [1, 1]
  );
  assert.equal(result.unmatched, 0);
  const withSubject = { ...split, subject: { reference: "Patient/synthetic" } };
  const miss = await checkProfiles(withSubject, {
    ...policy,
    rules: [rules[0]],
  });
  assert.deepEqual(
    [miss.valid, miss.unmatched, miss.profileFailed],
    [false, 1, 0]
  );
  const optional = await checkProfiles(withSubject, {
    ...policy,
    rules: [rules[0]],
    strict: false,
  });
  assert.equal(optional.valid, true);
});

test("unique blocks overlap, first reports suppressed matches, collect deduplicates targets", async () => {
  const rules = [
    rule("first", "specific", "true", url),
    rule("second"),
    rule("duplicate"),
  ];
  const obs = { ...row, subject: { reference: "Patient/synthetic" } };
  const conflict = await checkProfiles(obs, { ...policy, rules });
  assert.deepEqual(
    [conflict.valid, conflict.conflicts, conflict.assignments],
    [false, 1, 0]
  );
  const first = await checkProfiles(obs, { ...policy, rules, mode: "first" });
  assert.equal(first.valid, true);
  assert.deepEqual(
    first.routes.map((r) => [r.matched, r.assigned]),
    [
      [1, 1],
      [1, 0],
      [1, 0],
    ]
  );
  const collect = await checkProfiles(obs, {
    ...policy,
    rules,
    mode: "collect",
  });
  assert.deepEqual(
    [collect.valid, collect.assignments, collect.profileFailed],
    [false, 2, 1]
  );
  assert.deepEqual(
    collect.routes.map((r) => r.failed),
    [0, 1, 1]
  );
});
test("unavailable profiles, invalid expressions, and package errors fail closed", async () => {
  await assert.rejects(
    checkProfiles(row, { ...policy, derived: [] }),
    /target unavailable/
  );
  await assert.rejects(
    checkProfiles(row, {
      ...policy,
      rules: [rule("bad", "specific", "code ( =")],
    }),
    /Decision bad/
  );
  await assert.rejects(
    checkProfiles(row, {
      ...policy,
      rules: [rule("bad", "specific", "valueString")],
    }),
    /Boolean/
  );
  await assert.rejects(readIG(new Uint8Array([1, 2, 3])), /IG/);
  await assert.rejects(
    checkProfiles(row, {
      ...policy,
      packages: [{ bytes: new Uint8Array(), hash: "abc" }],
    }),
    /checksum/
  );
});

test("repeated date failure is one finding across base and derived checks", async () => {
  const url = "https://example.org/PatientWithName";
  const p = {
    ...policy,
    derived: [
      {
        url,
        name: "PatientWithName",
        required: ["name"],
        type: "Patient",
        base: "http://hl7.org/fhir/StructureDefinition/Patient",
      },
    ],
    rules: [{ ...rule("named"), type: "Patient", profile: url }],
  };
  const out = await checkProfiles(
    {
      resourceType: "Patient",
      name: [{ text: "privateValue" }],
      birthDate: "30/12/2000",
    },
    p
  );
  assert.equal(out.issues.length, 1);
  assert.equal(out.issues[0].path, "Patient.birthDate");
  assert.deepEqual(out.issues[0].profiles, ["R4", url]);
});

test("US Core catalog, dependency warnings and the real profile checks", async () => {
  const { readFile } = await import("node:fs/promises");
  const pkg = await readIG(
    await readFile(
      new URL("../src/fixtures/hl7.fhir.us.core-6.1.0.tgz", import.meta.url)
    )
  );
  assert.equal(pkg.profiles.filter((p) => p.type === type).length, 22);
  assert.equal(pkg.version, "6.1.0");
  assert.equal(
    pkg.hash,
    "f0ac3c6b5169ae829a967a3e75579f20c5b995cdc293aaa4883f124d68e94c25"
  );
  const profile = pkg.profiles.find((p) =>
    p.url.endsWith("/us-core-heart-rate")
  );
  const p = {
    ...policy,
    packages: [pkg],
    derived: [],
    rules: [rule("heart", "specific", "true", profile.url)],
  };
  const out = await checkProfiles(row, p);
  assert.ok(out.warnings.some((w) => w.includes("hl7.terminology.r4")));
  assert.equal(out.baseFailed, 0);
  assert.equal(out.profileFailed, 1);
  assert.ok(out.issues.some((i) => i.path === "Observation.subject"));
  await assert.rejects(
    checkProfiles(row, { ...p, packages: [pkg, pkg] }),
    /Duplicate profile/
  );
});

test("independent guides deduplicate a failing resource without leaking row keys", async () => {
  const { validationBlocks } = await import("../src/validationBlocks.ts");
  const blocks = validationBlocks({
    packages: [
      { name: "A", version: "1", profiles: [{ url }, { url: child }] },
      { name: "B", version: "2", profiles: [{ url: "other" }] },
    ],
    rules: [rule("one"), rule("two", "common", "true", "other")],
  });
  for (const profile of [url, child, "other"]) {
    const guide = blocks.guide(profile);
    guide.check(type, "privateRow");
    guide.record("privateRow", {
      severity: "error",
      type,
      path: "Observation.subject",
      code: "FS1011",
      message: "Required field is missing",
      hint: "",
      profiles: [profile],
      rules: [],
      count: 1,
    });
  }
  blocks.guide("other").check(type, "privateGoodRow");
  const result = blocks.finish().filter((b) => b.kind === "guide");
  assert.deepEqual(
    result.map((b) => [b.title, b.checked, b.failed, b.issues[0].count]),
    [
      ["A 1", 1, 1, 1],
      ["B 2", 2, 1, 1],
    ]
  );
  assert.deepEqual(result[0].issues[0].profiles, [url, child]);
  assert.equal(JSON.stringify(result).includes("private"), false);
});
