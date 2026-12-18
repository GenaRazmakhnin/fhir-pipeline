import { retention } from "./conformance";
import { useRef, useState } from "react";
import { transform, validate } from "./engine";
import { inventory, request } from "./inventory";
import type { Report } from "./runtime";

export type Job = {
  id: string;
  source: string;
  validation?: string;
  input: unknown;
  code: string;
  profile?: string;
  mappingIG?: Uint8Array;
  validationIG?: Uint8Array;
};
type Attempt = {
  code: string;
  output?: unknown;
  report?: Report;
  failure?: string;
  kept?: number | null;
};
type Step = {
  index: number;
  node: string;
  title: string;
  detail?: string;
  failed?: boolean;
  agent?: boolean;
};
type Session = {
  job: Job;
  steps: Step[];
  attempts: Attempt[];
  running: boolean;
  selected: number;
  goal: string;
};

export function payload(
  job: Job,
  goal: string,
  code: string,
  issues: string[],
) {
  const info = inventory(job.input);
  return {
    mapping: true,
    goal,
    draft: code,
    profile: job.profile || "FHIR R4",
    fields: info.paths.slice(0, 120).map((p) => p.slice(0, 120)),
    resources: info.counts
      .slice(0, 30)
      .map(([k, n]) => k.slice(0, 50) + " × " + n),
    issues: issues.slice(0, 12),
  };
}

export function useIterations() {
  const [session, update] = useState<Session>();
  const token = useRef(0);
  function cancel(clear = false) {
    token.current++;
    update((old) => (clear ? undefined : old && { ...old, running: false }));
  }
  function prepare(job: Job) {
    cancel(true);
    update({
      job,
      steps: [],
      attempts: [],
      running: false,
      selected: 0,
      goal: "",
    });
  }
  async function start(goal: string) {
    if (!session || session.running) return;
    const { job } = session;
    const run = ++token.current;
    let index = 0;
    const attempts: Attempt[] = [],
      steps: Step[] = [];
    let code = job.code;
    let issues: string[] = [];
    const current = () => run === token.current;
    function publish(running = true) {
      if (current())
        update({
          job,
          goal,
          attempts: attempts.map((a) => ({ ...a })),
          steps: [...steps],
          selected: index,
          running,
        });
    }
    async function step(
      node: string,
      title: string,
      detail?: string,
      failed = false,
      agent = false,
    ) {
      steps.push({ node, title, detail, index, failed, agent });
      publish();
      // Keep short local operations visible on the canvas.
      await new Promise((resolve) => setTimeout(resolve, 850));
      if (!current()) throw new Error("Cancelled");
    }
    async function evaluate() {
      const attempt: Attempt = { code };
      attempts.push(attempt);
      index = attempts.length - 1;
      issues = [];
      await step(
        job.id,
        "Check & execute FML",
        code.split("\n").length + " lines · local WASM",
      );
      try {
        attempt.output = await transform(job.input, code, job.mappingIG);
      } catch (e) {
        attempt.failure = e instanceof Error ? e.message : String(e);
        // Runtime warnings may include actual data. Only return diagnostic categories
        // and known element names to the model.
        const typo = attempt.failure.match(
          /has no element .([A-Za-z][A-Za-z0-9_]*)./,
        );
        issues = [
          typo
            ? "Unknown FHIR element " + typo[1]
            : "FML failed to compile or execute. Simplify the rules and verify source paths and types.",
        ];
        await step(job.id, "Mapping failed", attempt.failure, true);
        return;
      }
      await step(
        job.validation || job.id,
        "Validate output",
        job.profile || "FHIRSchema · R4",
      );
      attempt.report = await validate(
        attempt.output,
        job.validationIG,
        job.profile || undefined,
      );
      const { checked, valid, issues: diagnostics } = attempt.report;
      issues = diagnostics.map((d) => d.path.slice(0, 150) + " " + d.hint);
      if (index && attempts[0].output !== undefined) {
        attempt.kept = retention(attempts[0].output, attempt.output);
        if (attempt.kept != null && attempt.kept < 100) {
          issues.push(
            "Preserve populated fields of the original output. Only " +
              attempt.kept.toFixed(2) +
              " percent retained.",
          );
          await step(
            job.id,
            "Field coverage decreased",
            attempt.kept.toFixed(2) + "% retained vs first output",
            true,
          );
        }
      }
      await step(
        job.validation || job.id,
        valid ? "Validation passed" : "Validation failed",
        valid
          ? checked + " checked · " + diagnostics.length + " issues"
          : diagnostics[0]?.path + " · " + diagnostics[0]?.message,
        !valid,
      );
    }
    try {
      await step(
        job.source,
        "Inspect source",
        inventory(job.input).paths.length + " field paths",
      );
      if (code.trim()) await evaluate();
      for (let n = 1; n <= 3; n++) {
        await step(
          job.id,
          issues.length ? "Repair FML with Codex" : "Draft FML with Codex",
          "Attempt " +
            n +
            " of 3 · " +
            issues.length +
            (issues.length === 1 ? " diagnostic" : " diagnostics"),
          false,
          true,
        );
        const result = await request(
          "review",
          payload(job, goal, code, issues),
        );
        if (!current()) return;
        const candidate = String(result.summary)
          .replace(/^\x60\x60\x60\w*\s*|\s*\x60\x60\x60$/g, "")
          .trim();
        if (!candidate.startsWith("map ") && !candidate.startsWith("///"))
          throw new Error(candidate);
        if (candidate === code.trim()) {
          await step(
            job.id,
            "No changes proposed",
            "The agent returned the same FML. Review the mapping goal.",
          );
          return;
        }
        code = candidate;
        await evaluate();
        if (
          attempts[index].report?.valid &&
          (attempts[index].kept ?? 100) >= 100
        )
          break;
      }
    } catch (e) {
      if (current())
        steps.push({
          index,
          node: job.id,
          title: "Review stopped",
          detail: e instanceof Error ? e.message : String(e),
          failed: true,
        });
    } finally {
      publish(false);
    }
  }
  return {
    session,
    prepare,
    start,
    cancel,
    select: (selected: number) => update((s) => s && { ...s, selected }),
  };
}
