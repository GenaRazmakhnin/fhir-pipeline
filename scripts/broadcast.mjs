// The local stdio process is the only writer. Viewers receive aggregate frames,
// never source documents, credentials, package bytes or arbitrary UI commands.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { replay } from "./replay.mjs";
import { parse } from "../frontend/src/localSources.ts";
import { assessFile } from "../frontend/src/assessment.ts";
import { proposal } from "../frontend/src/audit.ts";
import { retention } from "../frontend/src/conformance.ts";
import { completeness } from "../frontend/src/completeness.ts";

async function fetchProject(project, path) {
  const res = await fetch(
    "http://127.0.0.1:3000/api/projects/" + project + path,
    { redirect: "error", signal: AbortSignal.timeout(20000) }
  );
  if (!res.ok) throw Error("Snapshot or graph unavailable");
  return res;
}

export function broadcastTool(tool, decision) {
  const positive = z.number().int().positive();
  tool(
    "run_live_mapping",
    "Run the saved project graph as a live, read-only preview for all project viewers. Specify the snapshot and zero-based file index from get_findings, and revision from list_versions. Optionally try an explained FML replacement. The supplied map and explanations are visible on the LAN. No patient literals. Saves the trace only, never modifies the workflow or delivers data.",
    {
      project: z.string().regex(/^[0-9a-f]{32}$/),
      snapshot: positive,
      revision: positive,
      file: z.number().int().min(0).max(255),
      draft: z
        .object({
          map: z.string().min(1).max(65536),
          decisions: z.array(decision).min(1).max(64),
        })
        .optional(),
      paceMs: z.number().int().min(0).max(2000).default(950),
    },
    async (args) => {
      const { project, revision, snapshot, file } = args;
      const request = (path) => fetchProject(project, path);
      const [workflow, run] = await Promise.all([
        request("/workflow?revision=" + revision).then((r) => r.json()),
        request("/runs/" + snapshot).then((r) => r.json()),
      ]);
      const selected = run.report?.files[file];
      if (!selected?.hash || selected.problem || run.run.status !== "complete")
        throw Error();
      const studioPath = "/?project=" + project + "&watch";
      const id = randomUUID();
      const { DatabaseSync } = await import("node:sqlite");
      const path = join(
        process.env.PIPELINE_DATA_DIR ||
          fileURLToPath(new URL("../", import.meta.url)),
        ".pipeline-studio",
        "studio.db"
      );
      const db = new DatabaseSync(path, { timeout: 5000 });
      try {
        db.exec("PRAGMA foreign_keys=ON");
        db.prepare(
          "UPDATE broadcasts SET state='interrupted', frame=json_set(frame,'$.state','interrupted') WHERE project=? AND state='running' AND updated<?"
        ).run(project, Date.now() - 180000);
        const insert =
          db.prepare(`INSERT OR IGNORE INTO broadcasts(id,project,snapshot,revision,state,updated,frame)
        SELECT ?,project,id,?,'running',?,? FROM assessments WHERE project=? AND id=? AND status='complete'`);
        const update = db.prepare(
          "UPDATE broadcasts SET state=?,updated=?,frame=? WHERE id=? AND state='running'"
        );
        let started = false;
        return await runBroadcast(
          args,
          workflow,
          selected.path,
          async () => {
            const response = await request(
              "/runs/" + snapshot + "/files/" + file
            );
            return parse(
              new File([await response.arrayBuffer()], selected.path),
              selected.path
            );
          },
          async (frame) => {
            const json = JSON.stringify(frame);
            if (!started) {
              if (
                !insert.run(
                  id,
                  revision,
                  frame.updated,
                  json,
                  project,
                  snapshot
                ).changes
              )
                throw Error("Busy");
              started = true;
            } else if (
              !update.run(frame.state, frame.updated, json, id).changes
            )
              throw Error("Interrupted");
          },
          id
        );
      } catch (e) {
        if (e.message === "Busy")
          return { error: "broadcast_busy", studioPath };
        throw e;
      } finally {
        db.close();
      }
    },
    false
  );
}

export async function runBroadcast(
  args,
  workflow,
  path,
  load,
  send,
  id = randomUUID()
) {
  const { project, snapshot, revision, file, paceMs = 0, draft } = args;
  const { graph, settings } = workflow;
  const candidate = draft ? proposal(JSON.stringify(draft)) : null;
  const byKind = (k) => graph.nodes.filter((n) => n.data.kind === k);
  if (
    candidate &&
    (!candidate.code || candidate.blocked || byKind("transform").length !== 1)
  )
    throw Error("Expected one transform and a complete proposal");
  const source = graph.nodes.find((n) =>
    ["directory", "input"].includes(n.data.kind)
  );
  if (!source || graph.nodes.length > 128 || graph.edges.length > 256)
    throw Error("Unsupported graph");
  const frame = {
    id,
    project,
    snapshot,
    revision,
    file,
    path,
    started: Date.now(),
    state: "running",
    steps: [],
    graph: {
      nodes: graph.nodes.map(({ id, position, data }) => ({
        id,
        position: { x: position.x, y: position.y },
        data: { kind: data.kind, folded: !!data.folded },
      })),
      edges: graph.edges.map(
        ({ id, source, target, sourceHandle, targetHandle }) => ({
          id,
          source,
          target,
          sourceHandle,
          targetHandle,
        })
      ),
    },
  };
  const studioPath = "/?project=" + project + "&watch";
  async function publish() {
    frame.updated = Date.now();
    await send(frame);
  }
  async function step(node, title, detail = "", error = false) {
    frame.steps.push({ node: node.id, title, detail, error });
    await publish();
    // Leave the explanation on screen long enough to read during a demo.
    if (paceMs)
      await delay(
        frame.draft?.step === frame.steps.length - 1 ? paceMs * 3 : paceMs
      );
  }
  let before,
    output,
    problem = "Source changed or unavailable. Analyze again.";
  try {
    await step(source, "Read snapshot", path);
    const input = await load();
    problem = "Cannot assess source.";
    const summary = byKind("summary")[0] ?? source;
    await step(summary, "Check source", "Structure and base FHIR R4");
    before = await assessFile(path, 0, input);
    if (before.problem) throw Error();
    frame.before = {
      checked: before.checked,
      errors: before.errors,
      warnings: before.warnings,
    };
    const top =
      before.findings.find((f) => f.severity === "error") ?? before.findings[0];
    await step(
      summary,
      before.errors ? "Input failed validation" : "Source analyzed",
      top ? top.path + " · " + top.message : before.records + " records",
      !!before.errors
    );
    problem = "Check the saved graph, settings and IG packages.";
    const result = await replay(graph, settings, input, {
      map: candidate?.code,
      async enter(node, state) {
        const k = node.data.kind;
        if (k === "contract") {
          problem = "Review data contract and profile settings.";
          await step(
            node,
            "Check data contract",
            state.policy?.rules?.length
              ? state.policy.rules.length + " profile rules"
              : "Field rules"
          );
        } else if (k === "mask" && state.mask)
          await step(node, "Apply masking rules");
        else if (k === "transform") {
          problem = "FML execution failed. Check the mapping and source types.";
          if (candidate) {
            frame.draft = {
              map: candidate.code,
              step: frame.steps.length,
              basis: state.pass
                ? "pass"
                : !state.map
                ? "new"
                : state.map.trim() === candidate.code
                ? "same"
                : "replacement",
              decisions: candidate.decisions,
            };
            const decision = candidate.decisions.find(
              (d) => d.action === "change"
            );
            await step(
              node,
              "MCP proposes FML",
              decision.source + " → " + decision.target
            );
          }
          await step(
            node,
            !candidate && state.pass ? "Pass through" : "Execute FML",
            candidate ? "Preview only" : "Version " + revision
          );
        } else if (k === "validate") {
          problem = "Validation could not finish. Check the selected profiles.";
          await step(node, "Validate output", "R4 and configured profiles");
        }
      },
      async leave(node, data, validated) {
        if (node.data.kind === "validate") {
          output = data;
          frame.after = {
            checked: validated.report.checked,
            errors: validated.report.issues.filter(
              (i) => i.severity === "error"
            ).length,
            assignments: validated.profiles?.assignments ?? 0,
          };
          await step(
            node,
            validated.report.valid ? "Validation passed" : "Validation failed",
            frame.after.checked +
              " checked · " +
              frame.after.errors +
              " errors",
            !validated.report.valid
          );
        }
      },
    });
    if (result.violations) {
      problem = result.violations + " contract violations";
      throw Error();
    }
    if (output === undefined) throw Error();
    frame.kept = retention(input, output);
    const after = completeness(output);
    const paths = new Set([
      ...(candidate?.decisions ?? [])
        .filter((d) => d.action === "change")
        .map((d) => d.target),
      ...before.findings.map((f) => f.path),
    ]);
    frame.coverage = [];
    for (const group of before.groups) {
      const out = after.find((g) => g.type === group.type);
      for (const field of group.fields) {
        const key = group.type + "." + field.path;
        if (!paths.has(key) || frame.coverage.length >= 12) continue;
        frame.coverage.push({
          path: key,
          before: field.present,
          total: group.total,
          after: out?.fields.find((f) => f.path === field.path)?.present ?? 0,
          outTotal: out?.total ?? 0,
        });
      }
    }
    const lost = frame.kept != null && frame.kept < 100;
    await step(
      byKind("validate").at(-1),
      "Compare completeness",
      frame.kept == null
        ? "No comparable fields"
        : frame.kept.toFixed(2) + "% retained",
      lost
    );
    frame.state = result.valid && !lost ? "passed" : "review";
  } catch {
    frame.state = "failed";
    frame.steps.push({
      node: frame.steps.at(-1)?.node ?? source.id,
      title: "Review stopped",
      detail: problem,
      error: true,
    });
  }
  await publish();
  const { state, before: initial, after, kept, coverage, steps } = frame;
  return {
    id,
    state,
    studioPath,
    before: initial,
    after,
    kept,
    coverage,
    steps: steps.length,
    ...(state === "failed" ? { problem } : {}),
  };
}
