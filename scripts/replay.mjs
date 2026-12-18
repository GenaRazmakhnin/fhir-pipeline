// A frozen, single data path. Never call a model or deliver resources here.
import { readFrozen } from "../frontend/src/frozen.ts";
import { applyMask } from "../frontend/src/mask.ts";
import { applyContract } from "../frontend/src/contract.ts";
import { transform } from "../frontend/src/engine.ts";
import { activePolicy, validateOutput } from "../frontend/src/profilePolicy.ts";
import { checkProfiles } from "../frontend/src/profiles.ts";
import { inventory } from "../frontend/src/inventory.ts";
import { parse } from "../frontend/src/localSources.ts";
import init from "@octofhir/wasm-r4";
import { readFile } from "node:fs/promises";

export async function replay(graph, settings, input, preview) {
  const config = await readFrozen(graph, settings);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const flow = graph.nodes.filter(
    (n) => !["ig", "server"].includes(n.data.kind)
  );
  const starts = flow.filter((n) =>
    ["directory", "input"].includes(n.data.kind)
  );
  let current = starts[0],
    data = input,
    policy,
    before,
    declare,
    mappingPolicy,
    validated;
  const steps = [];
  const seen = new Set();
  if (starts.length !== 1 || nodes.size !== graph.nodes.length)
    throw Error("Invalid source");
  while (current) {
    const {
      id,
      data: { kind },
    } = current;
    if (seen.has(id)) throw Error("Cycle");
    seen.add(id);
    const state = config[id];
    await preview?.enter(current, state, data);
    const contexts = graph.edges.filter(
      (e) => e.target === id && e.targetHandle === "context"
    );
    if (contexts.length > 1) throw Error("Ambiguous context");
    const ig = contexts.length ? config[contexts[0].source]?.bytes : undefined;
    const incoming = graph.edges.filter(
      (e) => e.target === id && e.targetHandle !== "context"
    );
    if (incoming.length !== (current === starts[0] ? 0 : 1))
      throw Error("Ambiguous input");
    if (kind === "contract") {
      if (!state.contract || mappingPolicy) throw Error("Incomplete contract");
      mappingPolicy = state.policy;
      policy = activePolicy(state.policy);
      declare = state.declare;
      if (policy && inventory(data).fhir)
        before = await checkProfiles(data, policy);
      const applied = applyContract(data, state.contract);
      if (applied.report.violations)
        return {
          valid: false,
          steps: [...steps, kind],
          violations: applied.report.violations,
        };
      data = applied.output;
      validated = undefined;
    } else if (kind === "mask") {
      data = (await applyMask(data, state.mask)).output;
      validated = undefined;
    } else if (kind === "transform") {
      if (preview?.map || !state.pass)
        data = await transform(
          data,
          preview?.map || state.map,
          ig,
          mappingPolicy
        );
      validated = undefined;
    } else if (kind === "validate") {
      validated = await validateOutput(data, {
        policy,
        before,
        declare,
        ig,
        profile: state.profile,
      });
      data = validated.output;
    } else if (!["directory", "input", "summary", "output"].includes(kind))
      throw Error("Unsupported block");
    await preview?.leave(current, data, validated);
    steps.push(kind);
    const edges = graph.edges.filter(
      (e) =>
        e.source === id &&
        e.targetHandle !== "context" &&
        nodes.get(e.target)?.data.kind !== "server"
    );
    if (edges.length > 1) throw Error("Branching unsupported");
    current = nodes.get(edges[0]?.target);
  }
  if (seen.size !== flow.length || !validated)
    throw Error("Expected final validation");
  const { report, profiles } = validated;
  return {
    steps,
    valid: report.valid,
    checked: report.checked,
    errors: report.issues.filter((i) => i.severity === "error").length,
    warnings: report.issues.filter((i) => i.severity === "warning").length,
    assignments: profiles?.assignments ?? 0,
  };
}
if (import.meta.main) {
  try {
    await init({
      module_or_path: await readFile(
        new URL(import.meta.resolve("@octofhir/wasm-r4/octofhir_wasm_bg.wasm"))
      ),
    });
    let raw = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) raw += chunk;
    const { graph, settings, content, path } = JSON.parse(raw);
    const data = await parse(
      new File([Buffer.from(content, "base64")], path),
      path
    );
    console.log(JSON.stringify(await replay(graph, settings, data)));
  } catch {
    console.log(JSON.stringify({ valid: false, failed: true }));
  }
}
