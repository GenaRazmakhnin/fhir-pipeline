import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../../scripts/mcp.mjs";

test("stdio advertises analysis and proposal tools without invoking an agent", async () => {
  const client = new Client({ name: "stdio-test", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [new URL("../../scripts/mcp.mjs", import.meta.url).pathname].map(
          decodeURIComponent
        ),
      })
    );
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "compare_coverage",
      "compare_profiles",
      "compare_snapshots",
      "create_project",
      "explain_constraint",
      "get_findings",
      "inspect_live",
      "inspect_profile",
      "inspect_source",
      "list_assessments",
      "list_packages",
      "list_projects",
      "list_sources",
      "list_versions",
      "open_live",
      "preview_live",
      "propose_mapping",
      "propose_profile_override",
      "run_assessment",
      "run_frozen",
      "run_live_mapping",
      "simulate_decisions",
      "suggest_profile_rules",
      "validate_contract",
    ]);
    assert.deepEqual(
      tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name),
      [
        "propose_mapping",
        "open_live",
        "preview_live",
        "create_project",
        "run_assessment",
        "run_frozen",
        "run_live_mapping",
      ]
    );
  } finally {
    await client.close();
  }
});

test("MCP validates proposals in WASM, withholds source values and only writes a local review draft", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipeline-mcp-"));
  const file = "sample 1.json";
  const source = {
    resourceType: "Patient",
    id: "secret",
    birthDate: "1999-01-02",
  };
  const data = {
    [file]: source,
    "other.json": { resourceType: "Patient", id: "private" },
  };
  const get = async (path) => {
    if (path === "sources")
      return { files: Object.keys(data).map((path) => ({ path, size: 100 })) };
    assert.match(path, /^sources\/file\?path=/);
    return structuredClone(data[decodeURIComponent(path.split("=")[1])]);
  };
  const server = await createServer({ directory, get });
  const client = new Client({ name: "mcp-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.doesNotMatch(JSON.stringify(result), /secret|private|1999/);
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  try {
    const info = await call("inspect_source", { file });
    assert.equal(info.checked, 1);
    const delta = await call("compare_coverage", {
      file,
      baseline: "other.json",
      type: "Patient",
    });
    assert.equal(
      delta.fields.find((f) => f.path === "birthDate").deltaPoints,
      100
    );
    assert.ok(
      (
        await client.callTool({
          name: "inspect_source",
          arguments: { file: "../invalid.json" },
        })
      ).isError
    );
    assert.deepEqual(await readdir(directory), []);
    const decisions = ["id", "birthDate"].map((key) => ({
      source: "$." + key,
      target: "Patient." + key,
      action: "change",
      reason: "Preserve the existing field",
    }));
    const draft =
      'map "http://example.org/Map" = "Main"\nuses "http://hl7.org/fhir/StructureDefinition/Patient" as target\ngroup Main(source src, target tgt : Patient) {\n src.id as i -> tgt.id = i;\n';
    const publish = (map, items = decisions) =>
      call("propose_mapping", { file, map, decisions: items });
    const blocked = await publish("", [
      { ...decisions[0], action: "needs_input", needed: "Specify target" },
    ]);
    assert.equal(blocked.blocked, true);
    const lost = await publish(draft + "}", decisions.slice(0, 1));
    assert.equal(lost.kept, 50);
    assert.equal(lost.valid, false);
    const complete = await publish(
      draft + " src.birthDate as d -> tgt.birthDate = d;\n}"
    );
    assert.equal(complete.valid, true);
    assert.equal(complete.kept, 100);
    assert.deepEqual(await readdir(directory), ["live.json"]);
    const live = await readFile(join(directory, "live.json"), "utf8");
    assert.doesNotMatch(live, /secret|private|1999/);
    assert.equal(JSON.parse(live).decisions.length, 2);
  } finally {
    await client.close();
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
