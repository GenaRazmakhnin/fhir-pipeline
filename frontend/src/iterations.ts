import { reviewKey } from "./reviewKey";
import { validateOutput } from "./profilePolicy";
import type { Policy, ProfileResult } from "./profileTypes";
import { proposal, type Exchange, type Audit } from "./audit";
import { retention } from "./conformance";
import { useRef, useState } from "react";
import { transform, validate } from "./engine";
import { inventory, request } from "./inventory";
import type { Report } from "./runtime";

export type Job = {
  freshFile?: string;
  reviewKey?: string;
  policy?: Policy;
  before?: ProfileResult;
  declare?: boolean;

  id: string;
  source: string;
  validation?: string;
  input: unknown;
  passthrough?: boolean;
  code: string;
  profile?: string;
  mappingIG?: Uint8Array;
  mappingPolicy?: Policy;
  validationIG?: Uint8Array;
};
type Attempt = {
  code: string;
  output?: unknown;
  report?: Report;
  profiles?: ProfileResult;
  failure?: string;
  kept?: number | null;
  recheck?: boolean;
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

export function useIterations(archive: (id: string, entry: Audit) => void) {
  const [session, update] = useState<Session>();
  const token = useRef(0);
  function cancel(clear = false) {
    token.current++;
    update((old) => (clear ? undefined : old && { ...old, running: false }));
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
    async function evaluate(recheck = false) {
      const attempt: Attempt = { code, recheck };
      attempts.push(attempt);
      index = attempts.length - 1;

      if (job.passthrough && !code) {
        attempt.output = job.input;
      } else {
        await step(
          job.id,
          "Check & execute FML",
          code.split("\n").length + " lines · local WASM",
        );
        try {
          attempt.output = await transform(
            job.input,
            code,
            job.mappingIG,
            job.mappingPolicy,
          );
        } catch (e) {
          attempt.failure = e instanceof Error ? e.message : String(e);
          await step(job.id, "Mapping failed", attempt.failure, true);
          return;
        }
      }
      await step(
        job.validation || job.id,
        recheck
          ? "Revalidate unchanged input"
          : job.freshFile && !code
            ? "Validate source"
            : "Validate output",
        job.profile || "FHIRSchema · R4",
      );
      if (job.policy)
        await step(
          job.validation || job.id,
          "Check profile decisions",
          job.policy.rules.filter((r) => r.enabled).length + " active rules",
        );
      const checkedOutput = await validateOutput(attempt.output, {
        ig: job.validationIG,
        profile: job.profile || undefined,
        policy: job.policy,
        before: job.before,
        declare: job.declare && !!code,
      });
      attempt.report = checkedOutput.report;
      attempt.output = checkedOutput.output;
      attempt.profiles = checkedOutput.profiles;
      const { checked, valid, issues: diagnostics } = attempt.report;
      if (attempt.profiles && !recheck) {
        for (const r of attempt.profiles.routes
          .filter((r) => r.enabled)
          .slice(0, 8)) {
          await step(
            job.validation || job.id,
            r.label,
            r.matched +
              " matched · " +
              r.assigned +
              " assigned · " +
              r.failed +
              " failed",
            r.failed > 0,
          );
        }
      }
      if (
        index &&
        attempts[0].output !== undefined &&
        (!job.freshFile || job.passthrough)
      ) {
        attempt.kept = retention(attempts[0].output, attempt.output);
        if (attempt.kept != null && attempt.kept < 100) {
          await step(
            job.id,
            "Field coverage decreased",
            attempt.kept.toFixed(2) + "% retained vs first output",
            true,
          );
        }
      }
      if(index && attempt.kept != null && attempt.kept >= 100){
        await step(job.id,"Compare completeness",attempt.kept.toFixed(2)+"% of populated FHIR fields retained");
      }
      await step(
        job.validation || job.id,
        valid ? "Validation passed" : "Validation failed",
        valid
          ? checked + " checked · " + diagnostics.length + " issues"
          : attempt.profiles
            ? attempt.profiles.profileFailed +
              " failed · " +
              attempt.profiles.conflicts +
              " conflicts · " +
              attempt.profiles.unmatched +
              " unmatched"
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
      {
        await step(
          job.id,
          "Load agent proposal",
          "Reading the latest MCP result",
          false,
          true,
        );
        const result = await request("agent");
        if (!current()) return;
        if (!result || result.file !== job.freshFile)
          throw Error("No current MCP proposal for this file.");
        if (
          result.reviewKey &&
          result.reviewKey !==
            (job.reviewKey ?? reviewKey(job.input, job.policy))
        )
          throw Error(
            "This MCP review belongs to a different input or profile policy. Request a new review.",
          );
        const call: Exchange = {
          prompt: "External agent via MCP · " + result.time,
          response: JSON.stringify(
            { map: result.map, decisions: result.decisions },
            null,
            2,
          ),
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
          if (job.policy && job.passthrough && !code && attempts[0]?.report) {
            await step(
              job.id,
              "No FML applied",
              "Keep the original resources and contract unchanged",
            );
            await evaluate(true);
          }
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

    start,
    cancel,
    select: (selected: number) => update((s) => s && { ...s, selected }),
  };
}
