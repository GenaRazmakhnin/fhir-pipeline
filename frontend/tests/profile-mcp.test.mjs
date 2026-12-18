import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

test("MCP US Core decisions, profile constraints and derived overrides use pinned definitions and withhold record values", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fhir-profile-test-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const file = "observations.json";
  const bundle = JSON.parse(
    await readFile(
      new URL("../../examples/sources/" + file, import.meta.url),
      "utf8",
    ),
  );
  bundle.entry[0].resource.id = "private-test-value";
  const get = async (route) => {
    if (route === "sources")
      return { files: [{ path: file, size: JSON.stringify(bundle).length }] };
    assert.equal(route, "sources/file?path=" + file);
    return structuredClone(bundle);
  };
  const original = process.env.FHIR_IG_DIR;
  process.env.FHIR_IG_DIR = fileURLToPath(
    new URL("../src/fixtures/", import.meta.url),
  );
  const { createServer } = await import("../../scripts/mcp.mjs").finally(() => {
    if (original === undefined) delete process.env.FHIR_IG_DIR;
    else process.env.FHIR_IG_DIR = original;
  });
  const server = await createServer({ get, directory });
  const client = new Client({ name: "profile-test", version: "1" });
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const call = async (name, args, fail = false) => {
    const res = await client.callTool({ name, arguments: args });
    assert.doesNotMatch(
      JSON.stringify(res),
      /private-test-value|Patient\/synthetic|synthetic-[0-9]|2026-01-01|beats\/minute/,
    );
    assert.equal(Boolean(res.isError), fail, name + " error state");
    if (!fail) return JSON.parse(res.content[0].text);
  };
  const packages = await call("list_packages", { type: "Observation" });
  const pkg = packages.find(
    (p) => p.name === "hl7.fhir.us.core" && p.version === "6.1.0",
  );
  assert.ok(pkg?.hash);
  assert.ok(
    pkg.profiles.length > 0 &&
      pkg.profiles.every((p) => p.type === "Observation"),
  );
  const { hash } = pkg;
  const policy = await call("suggest_profile_rules", { hash });
  assert.deepEqual(policy.packages, [
    { name: pkg.name, version: pkg.version, hash },
  ]);
  const heart = policy.rules.find((r) => r.id === "heart-rate");
  const bp = policy.rules.find((r) => r.id === "blood-pressure");
  assert.ok(heart.expression.includes("8867-4"));
  const query = { canonical: heart.profile, hash };
  const inspected = await call("inspect_profile", query);
  assert.equal(inspected.package.hash, hash);
  assert.equal(inspected.profile.type, "Observation");
  const path = "Observation.subject";
  const explain = await call("explain_constraint", { ...query, path });
  assert.equal(explain.elements.find((e) => e.id === path).min, 1);
  assert.ok(explain.elements.every((e) => e.id.startsWith(path)));
  const diff = await call("compare_profiles", {
    left: heart.profile,
    right: bp.profile,
    leftHash: hash,
    rightHash: hash,
  });
  assert.ok(diff.changes.some((c) => c.id.startsWith("Observation.component")));
  const args = { file, policy };
  const sim = await call("simulate_decisions", args);
  assert.equal(sim.conflicts, 1);
  assert.equal(sim.unmatched, 1);
  assert.equal(sim.checked, bundle.entry.length + 1);
  assert.equal(sim.routes.find((r) => r.id === heart.id).assigned, 2);
  const report = await call("validate_contract", args);
  assert.equal(report.valid, false);
  assert.equal(report.assignments, sim.assignments);
  assert.equal(report.baseFailed, 0);
  assert.equal(report.profileFailed, 2);
  assert.ok(report.routes.every((r) => !("expression" in r)));
  const subject = report.issues.filter((i) => i.path === path);
  assert.equal(subject.length, 1);
  assert.equal(subject[0].count, 1);
  assert.ok(subject[0].profiles.includes(heart.profile));
  assert.ok(subject[0].profiles.length >= 2);
  const child = {
    type: "Observation",
    name: "LocalHeartRate",
    url: "http://example.org/StructureDefinition/local-heart",
    base: heart.profile,
    required: ["performer"],
  };
  const preview = await call("propose_profile_override", {
    ...args,
    child,
    condition: heart.expression,
  });
  assert.equal(preview.valid, false);
  assert.deepEqual(preview.candidate.derived, [child]);
  assert.ok(
    preview.issues.some(
      (i) =>
        i.path === "Observation.performer" && i.profiles.includes(child.url),
    ),
  );
  const badHash = "wrong-hash";
  await call("inspect_profile", { ...query, hash: badHash }, true);
  await call(
    "validate_contract",
    {
      file,
      policy: {
        ...policy,
        packages: [{ ...policy.packages[0], hash: badHash }],
      },
    },
    true,
  );
  assert.deepEqual(await readdir(directory), []);
  const blocked = await call("propose_mapping", {
    ...args,
    map: "",
    decisions: [
      {
        source: "Observation",
        target: path,
        action: "needs_input",
        reason: "Reference unavailable",
        needed: "Verified patient key",
      },
    ],
  });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.valid, false);
  assert.equal(blocked.unchangedRecheck.profileFailed, report.profileFailed);
  assert.equal(blocked.unchangedRecheck.conflicts, report.conflicts);
  assert.equal(blocked.unchangedRecheck.baseFailed, 0);
  const { reviewKey } = await import("../src/reviewKey.ts");
  assert.equal(blocked.reviewKey, reviewKey(bundle, policy));
  assert.notEqual(
    blocked.reviewKey,
    reviewKey(bundle, { ...policy, mode: "first" }),
  );
  assert.notEqual(
    blocked.reviewKey,
    reviewKey({ ...bundle, entry: bundle.entry.slice(1) }, policy),
  );
  const snapshot = JSON.parse(
    await readFile(join(directory, "live.json"), "utf8"),
  );
  assert.equal(snapshot.map, "");
  assert.ok(!JSON.stringify(snapshot).includes("private-test-value"));
});
