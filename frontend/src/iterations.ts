import { grouped, proposal, type Exchange, type Audit } from "./audit";
import { retention } from "./conformance";
import { useRef, useState } from "react";
import { formatHints, transform, validate } from "./engine";
import { inventory, request } from "./inventory";
import type { Report } from "./runtime";

export type Job = {
  freshFile?: string;
  demo?: "repair" | "input";
  id: string;
  source: string;
  validation?: string;
  input: unknown;
  passthrough?: boolean;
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
  calls: Exchange[];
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
    fresh: !!job.freshFile,
    explain: true,
    goal,
    draft: code,
    profile: job.profile || "FHIR R4",
    fields: [
      ...info.paths.slice(0, 120).map((p) => p.slice(0, 120)),
      ...(job.freshFile && !info.fhir ? formatHints(job.input) : []),
    ],
    resources: info.counts
      .slice(0, 30)
      .map(([k, n]) => k.slice(0, 50) + " × " + n),
    issues: issues.slice(0, 12),
  };
}

export function useIterations(archive: (id: string, entry: Audit) => void) {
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
      calls: [],
      running: false,
      selected: 0,
      goal: "",
    });
  }
  async function start(goal: string, requested?: Job) {
    const selectedJob = requested ?? session?.job;
    if (!selectedJob || session?.running) return;
    const job = selectedJob;
    const run = ++token.current;
    let index = 0;
    const calls: Exchange[] = [];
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
          calls: calls.map((c) => ({ ...c })),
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
      if (job.passthrough && !code) {
        attempt.output = job.input;
      } else {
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
      }
      await step(
        job.validation || job.id,
        job.freshFile && !code ? "Validate source" : "Validate output",
        job.profile || "FHIRSchema · R4",
      );
      attempt.report = await validate(
        attempt.output,
        job.validationIG,
        job.profile || undefined,
      );
      const { checked, valid, issues: diagnostics } = attempt.report;
      issues = grouped(attempt.report).map(
        (d) =>
          d.severity +
          " " +
          d.path.slice(0, 150) +
          " × " +
          d.count +
          " " +
          d.message +
          " · " +
          d.hint,
      );
      if (
        index &&
        attempts[0].output !== undefined &&
        (!job.freshFile || job.passthrough)
      ) {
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
      if (code.trim() || job.passthrough) await evaluate();
      for (let n = 1; n <= 3; n++) {
        await step(
          job.id,
          code && issues.length
            ? "Repair FML with Codex"
            : "Draft FML with Codex",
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
        const call: Exchange = {
          prompt: result.prompt,
          response: result.summary,
          decisions: [],
        };
        calls.push(call);
        let parsed;
        try {
          parsed = proposal(call.response);
        } catch {
          throw Error(
            "Incomplete or unreadable Codex explanation. No change applied. Review the response.",
          );
        }
        call.decisions = parsed.decisions;
        if (parsed.blocked) {
          await step(
            job.id,
            "Needs input",
            parsed.decisions.find((d) => d.needed)?.needed,
            true,
          );
          return;
        }
        const candidate = parsed.code;
        if (!candidate || candidate === code.trim()) {
          await step(
            job.id,
            "No changes proposed",
            "No new FML returned. Review the field decisions.",
          );
          return;
        }
        call.version = attempts.length;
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
      if (current() && calls.length)
        archive(job.id, {
          name: job.freshFile,
          time: new Date().toISOString(),
          goal,
          calls,
          selected: -1,
          versions: attempts.map(({ code, report, kept, failure }) => ({
            code,
            report,
            kept,
            failure,
          })),
        });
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
