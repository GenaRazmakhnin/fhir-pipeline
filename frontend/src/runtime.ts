import { expandFml } from "./conditions.ts";
import { reviewKey } from "./reviewKey";
import { checkProfiles } from "./profiles";
import type { Policy, ProfileResult } from "./profileTypes";
import { activePolicy, validateOutput } from "./profilePolicy";
import { useAssessment } from "./useAssessment";
import type { Audit } from "./audit";
import {
  applyContract,
  createContract,
  type ContractConfig,
  type ContractReport,
} from "./contract";
import { applyMask, type MaskConfig, type MaskReport } from "./mask";
import { useIterations } from "./iterations";
import { useEffect, useRef, useState } from "react";
import type { Pipeline, Block } from "./blocks";
import { inventory, request } from "./inventory";
import { propose, transform, validate, inspectIG } from "./engine";

export type Report = Awaited<ReturnType<typeof validate>>;
export type RecordState = {
  policy?: Policy;
  declare?: boolean;
  profiles?: ProfileResult;
  history?: Audit[];
  sourceReport?: Report;
  autoContract?: boolean;
  contract?: ContractConfig;
  contractReport?: ContractReport;
  mask?: MaskConfig;
  maskReport?: MaskReport;
  effective?: { pass: boolean; map?: string };
  input?: unknown;
  name?: string;
  map?: string;
  pass?: boolean;
  bytes?: Uint8Array;
  ig?: Awaited<ReturnType<typeof inspectIG>>;
  profile?: string;
  connection?: string;
  output?: unknown;
  report?: Report;
  previous?: Report;
  error?: string;
  status?: string;
  response?: unknown;
};
type Records = Record<string, RecordState>;
export function parse(raw: string) {
  if (!raw.trim()) throw new Error("Choose a JSON file or paste JSON first.");
  return JSON.parse(raw.replace(/^\uFEFF/, ""));
}
export function useRuntime(graph: Pipeline, edit: (id?: string) => void, reader?:Parameters<typeof useAssessment>[0]) {
  const scan = useAssessment(reader);
  const loop = useIterations((id, entry) => {
    const name = entry.name ?? records[ancestors(id).at(-1)?.id ?? ""]?.name;
    set((old) => ({
      ...old,
      [id]: {
        ...old[id],
        history: [{ ...entry, name }, ...(old[id]?.history ?? [])],
      },
    }));
  });
  const [records, set] = useState<Records>({});
  const [busy, setBusy] = useState("");
  const [frozen, lock] = useState(false);
  const lockedRef = useRef(false);
  const [events, log] = useState<
    { id: string; label: string; result: string; failed: boolean; ms: number }[]
  >([]);
  const epoch = useRef(0);
  const { nodes, edges } = graph;
  function upstream(id: string) {
    const seen = new Set<string>();
    let prev = parent(id);
    while (prev && !seen.has(prev.id)) {
      seen.add(prev.id);
      const record = records[prev.id];
      if (record?.contractReport?.violations) return undefined;
      if (record?.output !== undefined) return record.output;
      if (record?.input !== undefined) return record.input;
      if (
        prev.data.kind !== "summary" &&
        !(prev.data.kind === "mask" && !record?.mask) &&
        !(prev.data.kind === "contract" && !record?.contract)
      )
        break;
      prev = parent(prev.id);
    }
  }
  const signature = JSON.stringify([
    nodes.map((n) => n.id),
    edges.map((e) => [e.source, e.target, e.targetHandle]),
  ]);
  function incoming(id: string, context = false) {
    return edges.filter(
      (e) => e.target === id && (e.targetHandle === "context") === context,
    );
  }
  function parent(id: string) {
    return nodes.find((n) => n.id === incoming(id)[0]?.source);
  }
  function context(id: string) {
    return incoming(id, true)
      .map((e) => records[e.source])
      .find((s) => s?.bytes);
  }
  function ancestors(id: string) {
    const chain: Block[] = [];
    let node = parent(id);
    while (node && !chain.includes(node)) {
      chain.push(node);
      node = parent(node.id);
    }
    return chain;
  }
  function origin(id: string) {
    return records[ancestors(id).at(-1)?.id ?? id]?.input;
  }
  function violations(id: string) {
    return ancestors(id).reduce(
      (n, b) => n + (records[b.id]?.contractReport?.violations ?? 0),
      0,
    );
  }
  const target =
    nodes.find((n) => n.data.kind === "output") ??
    nodes.find((n) => n.data.kind === "validate");
  const path = target ? [target, ...ancestors(target.id)] : [];
  const check = path.find((n) => !["output", "summary"].includes(n.data.kind));
  const canFreeze =
    !!target &&
    !!records[target.id]?.status &&
    check?.data.kind === "validate" &&
    records[check.id]?.report?.valid === true &&
    !violations(target.id) &&
    nodes.every(
      (n) => path.includes(n) || ["ig", "server"].includes(n.data.kind),
    );
  function freeze() {
    if (frozen) {
      lockedRef.current = false;
      lock(false);
      return;
    }
    if (!canFreeze || busy || loop.session?.running) return;
    loop.cancel(true);
    set((all) =>
      Object.fromEntries(
        Object.entries(all).map(([id, r]) => [id, { ...r, ...r.effective }]),
      ),
    );
    lockedRef.current = true;
    lock(true);
  }
  function cleared(r: RecordState): RecordState {
    const { input, name, map, pass, bytes, ig, profile } = r;
    return {
      connection: r.connection,
      history: r.history,
      policy: r.policy,
      declare: r.declare,
      autoContract: r.autoContract,
      contract: r.contract,
      mask: r.mask,
      input,
      name,
      map,
      pass,
      bytes,
      ig,
      profile,
      previous: r.report ?? r.previous,
    };
  }
  useEffect(() => {
    loop.cancel(true);
    epoch.current++;
    setBusy("");
    set((all) =>
      Object.fromEntries(
        nodes.filter((n) => all[n.id]).map((n) => [n.id, cleared(all[n.id])]),
      ),
    );
  }, [signature]);

  function patch(id: string, changes: RecordState) {
    if (lockedRef.current && !("error" in changes) && !("input" in changes))
      return;
    loop.cancel(true);
    epoch.current++;
    setBusy("");
    const clear = new Set([id]);
    clear.forEach((source) =>
      edges
        .filter((e) => e.source === source)
        .forEach((e) => clear.add(e.target)),
    );
    set((all) => {
      const next = { ...all };
      clear.forEach((k) => {
        next[k] = cleared(all[k] ?? {});
      });
      if ("input" in changes)
        clear.forEach((k) => {
          next[k].previous = undefined;
        });
      next[id] = { ...next[id], ...changes };
      if (changes.contract) next[id].autoContract = false;
      return next;
    });
  }
  function reset(initial: Records = {}) {
    scan.reset();
    lockedRef.current = false;
    lock(false);
    log([]);
    loop.cancel(true);
    epoch.current++;
    setBusy("");
    set(initial);
  }

  function restore(settings: Records) {
    reset(settings);
    lockedRef.current = true;
    lock(true);
    edit(nodes.find((n) => ["directory", "input"].includes(n.data.kind))?.id);
  }

  async function dropFile(id: string, file: File) {
    edit(id);
    const token = ++epoch.current;
    try {
      if (file.size > 16 * 1024 * 1024)
        throw new Error("Maximum file size is 16 MiB.");
      const input = parse(await file.text());
      if (token === epoch.current)
        patch(id, { input, name: file.name, status: file.name });
    } catch (error) {
      if (token === epoch.current)
        patch(id, {
          input: undefined,
          name: undefined,
          error: "Could not parse JSON. Check file size and syntax.",
        });
    }
  }
  async function deliver(node: Block) {
    const { id } = node;
    const prepared = records[id];
    if (prepared?.output === undefined || prepared.response || busy) return;
    const token = ++epoch.current;
    setBusy(id);
    try {
      const response = await request("destination", {
        confirm: true,
        connection: prepared.connection ?? "default",
        resource: prepared.output,
      });
      if (token === epoch.current)
        set((all) => ({
          ...all,
          [id]: { ...prepared, response: response.status, status: "Sent" },
        }));
    } catch (e) {
      if (token === epoch.current)
        patch(id, {
          error: "Delivery failed. Verify the destination before retrying.",
        });
    } finally {
      if (token === epoch.current) setBusy("");
    }
  }
  const session = loop.session;
  const selected = session?.attempts[session.selected];
  const canAccept = !!(
    session &&
    !session.running &&
    !busy &&
    !frozen &&
    selected?.report?.valid &&
    (selected.kept ?? 100) >= 100 &&
    session.calls.some((c) => c.version === session.selected)
  );
  function accept() {
    const s = session,
      a = selected;
    if (!canAccept || !s || !a || lockedRef.current) return;
    const { id } = s.job;
    const history = records[id]?.history?.map((entry, i) =>
      i === 0 ? { ...entry, selected: s.selected } : entry,
    );
    const changes = { map: a.code, pass: false, history };
    patch(id, changes);
    const validation = nodes.find((n) => n.id === s.job.validation);
    if (validation) void run(validation, { id, changes });
  }
  function mapFile(source: string, file: string) {
    if (
      !file ||
      scan.folder ||
      busy ||
      lockedRef.current ||
      loop.session?.running
    )
      return;
    const transforms = nodes.filter(
      (n) =>
        n.data.kind === "transform" && ancestors(n.id).at(-1)?.id === source,
    );
    const target = transforms[0];
    const checks = nodes.filter(
      (n) => n.data.kind === "validate" && parent(n.id)?.id === target?.id,
    );
    if (transforms.length !== 1 || checks.length !== 1) {
      patch(source, {
        error:
          "Connect one FML Transform followed by Validate, or open Source assessment in a new tab.",
      });
      edit(source);
      return;
    }
    loop.cancel(true);
    void run(target, undefined, { file, check: checks[0] });
  }
  async function run(
    end: Block,
    override?: { id: string; changes: RecordState },
    draft?: { file: string; check: Block },
  ) {
    if (loop.session?.running) return;
    const token = ++epoch.current;
    log([]);
    let current = end;
    const chain: Block[] = [];
    try {
      while (true) {
        if (chain.includes(current))
          throw new Error("Remove the cycle before running this pipeline.");
        chain.unshift(current);
        if (["input", "directory"].includes(current.data.kind)) break;
        if (incoming(current.id).length !== 1)
          throw new Error("Connect exactly one data source.");
        current = parent(current.id)!;
      }
      if (
        !draft &&
        chain[0].data.kind === "directory" &&
        records[chain[0].id]?.input === undefined &&
        chain[1]?.data.kind === "summary"
      ) {
        edit(chain[1].id);
        void scan.start(chain[1].id);
        return;
      }
      // A new execution may produce different IDs or timestamps. Invalidate old downstream previews.
      const stale = new Set(chain.map((n) => n.id));
      stale.forEach((id) =>
        edges
          .filter((e) => e.source === id)
          .forEach((e) => stale.add(e.target)),
      );
      set((all) => {
        const next = { ...all };
        stale.forEach((id) => {
          const old = all[id];
          if (old)
            next[id] = draft
              ? { ...cleared(old), previous: undefined }
              : { ...cleared(old) };
        });
        return next;
      });
      let blocked: Block | undefined;
      let data: unknown;
      let original: unknown;
      let report: Report | undefined;
      let validation: Block | undefined;
      let mappingPolicy: Policy | undefined;
      let policy: Policy | undefined,
        before: ProfileResult | undefined,
        declare = false;
      for (const node of chain) {
        if (token !== epoch.current) return;
        current = node;
        const {
          id,
          data: { kind },
        } = node;
        const started = performance.now();
        const state =
          override?.id === id ? override.changes : records[id] ?? {};
        const change: RecordState = {};
        setBusy(id);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        if (token !== epoch.current) return;
        const pkg = context(id);
        if (incoming(id, true).length > 1)
          throw new Error("Connect one IG package per block.");
        if (kind === "input" || kind === "directory") {
          if (draft) {
            data = await scan.get(
              "sources/file?path=" + encodeURIComponent(draft.file),
            );
            original = data;
            change.input = data;
            change.name = draft.file;
            change.status = draft.file;
          } else {
            if (state.input === undefined)
              throw new Error("Load a JSON source to start.");
            data = state.input;
            change.status = state.name || "JSON loaded";
          }
        } else if (kind === "summary") {
          const info = inventory(data);
          if (info.fhir) {
            try {
              change.sourceReport = await validate(data);
            } catch {
              change.status = "R4 check unavailable";
            }
          }
          change.status ??= change.sourceReport?.issues.length
            ? change.sourceReport.issues.length + " input findings"
            : info.counts.length
            ? info.counts.length + " resource types"
            : info.paths.length + " paths";
        } else if (kind === "contract") {
          mappingPolicy = state.policy;
          const active = activePolicy(state.policy);
          if (active) {
            if (policy)
              throw Error("Use one profile decision table per data path.");
            policy = active;
            declare = !!state.declare;
            if (inventory(data).fhir) {
              before = await checkProfiles(data, policy);
              change.profiles = before;
            }
          }
          // A locked contract stays fixed across source changes, including in Frozen mode.
          change.autoContract = !state.contract || state.autoContract;
          change.contract =
            draft && state.autoContract
              ? createContract(data)
              : state.contract ?? createContract(data);
          const result = applyContract(data, change.contract);
          change.contractReport = result.report;
          const { violations, warnings, excluded } = result.report;
          if (violations) blocked = node;
          change.status = violations
            ? violations + " violations"
            : warnings
            ? warnings + " warnings"
            : excluded
            ? excluded + " excluded"
            : "Contract met";
          data = result.output;
          validation = undefined;
          report = undefined;
        } else if (kind === "mask") {
          const result = await applyMask(data, state.mask);
          change.maskReport = result.report;
          change.status = state.mask
            ? result.report.changed + " changes"
            : "Off · unchanged";
          data = result.output;
          validation = undefined;
          report = undefined;
        } else if (kind === "transform") {
          if (draft) {
            const validation = draft.check.id;
            const profile = records[validation]?.profile;
            const validationIG = context(validation)?.bytes;
            if (
              incoming(validation, true).length > 1 ||
              (profile && !validationIG)
            )
              throw Error("Check the validation profile and IG connection.");
            const passthrough = inventory(data).fhir;
            setBusy("");
            edit(id);
            void loop.start("Review external FML proposal", {
              id,
              source: chain[0].id,
              input: data,
              validation,
              profile,
              validationIG,
              mappingIG: pkg?.bytes,
              policy,
              before,
              declare,
              mappingPolicy,
              code: "",
              freshFile: draft.file,
              reviewKey: policy ? reviewKey(original, policy) : undefined,
              passthrough,
            });
            return;
          }
          const pass = state.pass ?? inventory(data).fhir;
          change.effective = {
            pass,
            map: pass ? state.map : state.map ?? propose(data),
          };
          if (pass) {
            change.status = "Pass-through";
          } else {
            const map = change.effective.map!;
            if (!map.trim())
              throw new Error(
                "No automatic mapping for these fields. Enter FML to continue.",
              );
            data = await transform(data, map, pkg?.bytes, mappingPolicy);
            change.effective.map = expandFml(map, mappingPolicy);
            change.status = "Mapped";
          }
          report = undefined;
          validation = undefined;
        } else if (kind === "validate") {
          if (state.profile && !pkg)
            throw new Error("Reload the IG or select base R4.");
          const checked = await validateOutput(data, {
            policy,
            before,
            declare,
            ig: pkg?.bytes,
            profile: state.profile || undefined,
          });
          report = checked.report;
          data = checked.output;
          change.profiles = checked.profiles;
          validation = node;
          change.report = report;
          change.previous = state.report ?? state.previous;
          change.status = report.valid
            ? "Passed · " + report.checked + " checked"
            : "Failed · " + report.issues.length + " issues";
        } else if (kind === "server") {
          if (!report || !validation)
            throw new Error("Connect validation before sending.");
          if (!report.valid) {
            edit(validation.id);
            return;
          }
          change.status = "Ready to send";
          if (Array.isArray(data))
            throw new Error("Send one resource or a collection Bundle.");
        } else
          change.status =
            report?.valid === false ? "Validation failed" : "Ready";
        if (kind === "contract" && policy && !blocked)
          change.status =
            String(policy.rules.filter((r) => r.enabled).length) +
            " profile rules";
        if (kind === "validate" && change.profiles)
          change.status =
            (report?.valid ? "Passed" : "Failed") +
            " · " +
            change.profiles.assignments +
            " IG checks";
        if (token !== epoch.current) return;
        log((old) => [
          ...old,
          {
            id,
            label: node.data.label,
            result: change.status ?? "Done",
            failed:
              !!change.contractReport?.violations ||
              change.report?.valid === false ||
              (kind === "output" && report?.valid === false),
            ms: Math.round(performance.now() - started),
          },
        ]);
        const output =
          blocked || (kind === "output" && report?.valid === false)
            ? undefined
            : data;
        set((all) => ({
          ...all,
          [id]: {
            ...all[id],
            error: undefined,
            response: undefined,
            output,
            ...change,
          },
        }));
        if (blocked) {
          edit(blocked.id);
          return;
        }
      }
      if (token === epoch.current)
        edit(report && !report.valid ? validation?.id : end.id);
    } catch (e) {
      if (token !== epoch.current) return;
      const id = current.id;
      log((old) => [
        ...old,
        {
          id,
          label: current.data.label,
          result: "Execution stopped",
          failed: true,
          ms: 0,
        },
      ]);
      patch(id, { error: e instanceof Error ? e.message : String(e) });
      edit(id);
    } finally {
      if (token === epoch.current) setBusy("");
    }
  }
  return {
    nodes,
    edit,
    loop,
    ancestors,
    mapFile,
    canAccept,
    accept,
    events,
    frozen,
    freeze,
    canFreeze,
    origin,
    violations,
    records,
    busy:
      (scan.state?.running ? scan.state.id : "") ||
      busy ||
      (loop.session?.running ? loop.session.steps.at(-1)?.node : ""),
    parent,
    context,
    patch,
    reset,
    run,
    scan: {
      ...scan,
      start(id: string) {
        loop.cancel(true);
        return scan.start(id);
      },
    },
    deliver,
    upstream,
    restore,
    dropFile,
  };
}
export type Runtime = ReturnType<typeof useRuntime>;
