import { ContractBoard } from "./ContractBoard";
import ContractEditor from "./ContractEditor";
import { DependencyPicker } from "./ProfileSummary";
import { completeness, type Group } from "./completeness";
import type { ContractConfig } from "./contract";
import { useEditorQuery } from "./EditorRoute";
import { RouteMap } from "./RouteMap";
import { PathEditor } from "./PathEditor";
import { resolveConditions } from "./conditions";
import { useState, useRef, useEffect, useMemo } from "react";
import {
  Plus,
  X,
  PackageOpen,
  Download,
  Upload,
  Play,
  ChevronDown,
  ChevronUp,
  Trash2,
  GitBranch,
  BookOpen,
  ClipboardCheck,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import { suggestRules } from "./profilePolicy";
import { derivedDefinition } from "./exportDerived";
import { z } from "zod";
import { checkProfiles, readIG } from "./profiles";
import type {
  Decision,
  Derived,
  PackageInfo,
  Policy,
  ProfileInfo,
  ProfileResult,
} from "./profileTypes";
import { ProfileReport } from "./ProfileReport";
import "./profileEditor.css";
import "./decisions.css";
import { ConditionLibrary } from "./ConditionLibrary";
import { LiveDecisions } from "./LiveDecisions";

type Props = {
  input?: unknown;
  policy?: Policy;
  onChange: (
    p: Policy,
    fields: ContractConfig | undefined,
    declare: boolean
  ) => void;
  fields?: ContractConfig;
  source?: string;
  initialType?: string;
  groups?: Group[];
  declare?: boolean;
  close: () => void;
  disabled: boolean;
  linked?: Uint8Array;
};
const blank: Policy = {
  packages: [],
  rules: [],
  derived: [],
  mode: "unique",
  strict: false,
};
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) =>
    n.toString(16)
  ).join("-");
const loinc = "http://loinc.org",
  category = "http://terminology.hl7.org/CodeSystem/observation-category";
const literal = (s: string) =>
  "'" + s.replaceAll("\\", "\\\\").replaceAll("'", "\\'") + "'";
function coding(path: string, system: string, code: string) {
  return (
    path +
    ".where(system = " +
    literal(system) +
    " and code = " +
    literal(code) +
    ").exists()"
  );
}
const fieldName = z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/);
const text = z.string().trim().min(1);
const conditionName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
const manifest = z.object({
  conditions: z
    .array(z.object({ name: conditionName, expression: text }))
    .default([]),
  packages: z.array(z.object({ hash: text, name: text, version: text })),
  rules: z.array(
    z.object({
      id: text,
      condition: conditionName.optional(),
      type: fieldName,
      profile: text,
      enabled: z.boolean(),
      label: text,
      expression: z.string().trim(),
      group: z.enum(["common", "specific", "fallback"]),
    })
  ),
  derived: z.array(
    z.object({
      name: text,
      type: fieldName,
      url: z.string().url(),
      base: text,
      required: z
        .array(
          z
            .string()
            .regex(/^([a-zA-Z][a-zA-Z0-9]*\.)*[a-zA-Z][a-zA-Z0-9]*(\[x\])?$/)
        )
        .min(1),
    })
  ),
  strict: z.boolean(),
  mode: z.enum(["unique", "collect", "first"]),
});
function download(draft: Policy) {
  const body = JSON.stringify(
    {
      ...draft,
      packages: draft.packages.map(({ name, version, hash }) => ({
        name,
        version,
        hash,
      })),
    },
    null,
    2
  );
  saveJson(body, "profile-policy.json");
}
function saveJson(body: string, filename: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function restore(json: string, packages: PackageInfo[]): Policy {
  const cfg = manifest.parse(JSON.parse(json));
  const matched = cfg.packages.map((p) => {
    const found = packages.find(
      (q) => q.hash === p.hash && q.name === p.name && q.version === p.version
    );
    if (!found) throw Error("Attach matching packages first.");
    return found;
  });
  if (
    new Set(cfg.rules.map((r) => r.id)).size !== cfg.rules.length ||
    new Set(matched).size !== matched.length
  )
    throw Error();
  return resolveConditions({ ...cfg, packages: matched });
}

function Condition({
  disabled,
  rule,
  patch,
}: {
  disabled: boolean;
  rule: Decision;
  patch: (v: Partial<Decision>) => void;
}) {
  const [kind, pick] = useState("code.coding"),
    [system, changeSystem] = useState(loinc),
    [code, setCode] = useState(""),
    [op, join] = useState("replace");
  const id = kind === "identifier",
    path = kind === "field";
  const val = code.trim(),
    sys = system.trim();
  const condition = path
    ? val + ".exists()"
    : id
    ? "identifier.where(system = " +
      literal(sys) +
      (val ? " and value = " + literal(val) : "") +
      ").exists()"
    : coding(kind, sys, val);
  const valid = path
    ? /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/.test(val)
    : sys && (id || val);
  return (
    <>
      <div className="pe-row">
        <label className="pe-cell pe-grow">
          Condition
          <select
            value={kind}
            onChange={(e) => {
              const k = e.target.value;
              pick(k);
              setCode("");
              changeSystem(
                k === "category.coding"
                  ? category
                  : k === "code.coding"
                  ? loinc
                  : ""
              );
            }}
          >
            <option value="code.coding">Code · coding</option>
            <option value="category.coding">Category · coding</option>
            <option value="identifier">Identifier</option>
            <option value="field">Field exists</option>
          </select>
        </label>
        {!path && (
          <label className="pe-cell pe-grow">
            System
            <input
              placeholder="https://example.org/system"
              value={system}
              onChange={(e) => changeSystem(e.target.value)}
            />
          </label>
        )}
        <label className="pe-cell pe-grow">
          {path ? "Field path" : id ? "Value (optional)" : "Code"}
          <input
            value={code}
            placeholder={path ? "subject" : id ? "System only" : "8867-4"}
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
        <label className="pe-cell">
          Operation
          <select value={op} onChange={(e) => join(e.target.value)}>
            <option value="replace">Replace</option>
            <option value="and">AND</option>
            <option value="or">OR</option>
          </select>
        </label>
        <button
          className="minor"
          disabled={!valid || (op !== "replace" && !rule.expression.trim())}
          onClick={() => {
            patch({
              expression:
                op === "replace"
                  ? condition
                  : "(" + rule.expression + ") " + op + " (" + condition + ")",
            });
            setCode("");
          }}
        >
          Set condition
        </button>
      </div>
      <small>
        System and value must occur in the same entry. Only use non-sensitive
        constants. Expressions are included in policy exports.
      </small>
      <div className="pe-row" style={{ marginTop: 12 }}>
        <div className="pe-cell pe-grow">
          Active FHIRPath
          <PathEditor
            disabled={disabled}
            resource={rule.type}
            value={rule.expression}
            onChange={(expression) => patch({ expression })}
          />
        </div>
        <button className="minor" onClick={() => patch({ expression: "true" })}>
          All {rule.type}
        </button>
      </div>
    </>
  );
}

function Derive({
  profile,
  add,
  cancel,
  known,
}: {
  profile: ProfileInfo;
  add: (v: Derived) => void;
  cancel: () => void;
  known: Set<string>;
}) {
  const [name, rename] = useState("Local" + profile.type),
    [url, change] = useState(
      "https://example.org/fhir/StructureDefinition/local-" +
        profile.type.toLowerCase()
    ),
    [fields, set] = useState("");
  const required = [...new Set(fields.split(/[\s,]+/).filter(Boolean))];
  const valid =
    /^https?:\/\/[^\s|#]+$/.test(url) &&
    !known.has(url) &&
    /^[A-Z][a-zA-Z0-9_]{0,254}$/.test(name) &&
    required.length > 0 &&
    required.every((k) => fieldName.safeParse(k).success);
  return (
    <div className="pe-note">
      <h3>Derive from {profile.name}</h3>
      <p>
        Create a child profile with additional minimum cardinalities. The
        package stays unchanged. Use an owned canonical for deployment.
      </p>
      <div className="pe-grid">
        <label className="pe-cell">
          Name · PascalCase
          <input value={name} onChange={(e) => rename(e.target.value)} />
        </label>
        <label className="pe-cell">
          Canonical URL
          <input value={url} onChange={(e) => change(e.target.value)} />
        </label>
        <label className="pe-cell">
          Required fields · min 1
          <input
            placeholder="performer, encounter"
            value={fields}
            onChange={(e) => set(e.target.value)}
          />
        </label>
      </div>
      <p>
        Enter top-level element names from {profile.type}. Test the new rule
        before saving.
      </p>
      {known.has(url) && (
        <p className="pe-invalid">Choose an unused canonical.</p>
      )}
      <div className="pe-row">
        <button className="minor" onClick={cancel}>
          Cancel
        </button>
        <button
          className="primary"
          disabled={!valid}
          onClick={() =>
            add({ name, url, type: profile.type, base: profile.url, required })
          }
        >
          Create profile & rule
        </button>
      </div>
    </div>
  );
}

type ElementInfo = {
  id?: string;
  path: string;
  min?: number;
  max?: string;
  mustSupport?: boolean;
  type?: { code?: string }[];
  sliceName?: string;
  slicing?: {
    rules?: string;
    discriminator?: { type?: string; path?: string }[];
  };
  binding?: { strength?: string; valueSet?: string };
  constraint?: { key?: string; severity?: string }[];
};
type Sections = {
  snapshot?: { element?: ElementInfo[] };
  differential?: { element?: ElementInfo[] };
};
async function inspectDefinition(
  pkg: PackageInfo,
  url: string
): Promise<Sections> {
  // readIG has already initialized the WASM instance for this package.
  const { readPackage } = await import("@octofhir/wasm-r4");
  const { resources } = readPackage(pkg.bytes);
  const sd = resources.find(
    (s: { resourceType: string; url?: string }) =>
      s.resourceType === "StructureDefinition" && s.url === url
  );
  if (!sd) throw Error();
  return { snapshot: sd.snapshot, differential: sd.differential };
}

function ElementTable({ sections }: { sections: Sections }) {
  const snap = sections.snapshot?.element ?? [],
    diff = sections.differential?.element ?? [];
  const [view, setView] = useState(snap.length ? "snapshot" : "differential");
  const [query, search] = useState("");
  const [limit, show] = useState(60);
  const [scope, filter] = useState("");
  const source = view === "snapshot" ? snap : diff;
  const matches = source.filter(
    (e) =>
      (e.id + " " + e.path + " " + (e.sliceName ?? ""))
        .toLowerCase()
        .includes(query.trim().toLowerCase()) &&
      (!scope ||
        (scope === "ms" && e.mustSupport) ||
        (scope === "slice" && (e.sliceName || e.slicing)) ||
        (scope === "binding" && e.binding) ||
        (scope === "constraints" && e.constraint?.length))
  );
  if (!snap.length && !diff.length)
    return <p>No element definitions in this package.</p>;
  return (
    <>
      <div className="pe-row pe-elements">
        <select
          value={view}
          onChange={(e) => {
            setView(e.target.value);
            show(60);
          }}
          aria-label="Element definitions"
        >
          <option value="snapshot" disabled={!snap.length}>
            Snapshot ({snap.length})
          </option>
          <option value="differential" disabled={!diff.length}>
            Differential ({diff.length})
          </option>
        </select>
        <input
          className="pe-grow"
          aria-label="Search element path"
          placeholder="Search path or slice"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            show(60);
          }}
        />
        <select
          value={scope}
          onChange={(e) => {
            filter(e.target.value);
            show(60);
          }}
          aria-label="Filter constraints"
        >
          <option value="">All elements</option>
          <option value="ms">Must Support</option>
          <option value="slice">Slicing</option>
          <option value="binding">Bindings</option>
          <option value="constraints">Invariants</option>
        </select>
        <small>{matches.length} matches</small>
      </div>
      <small>
        {view === "differential"
          ? "Only authored constraints are shown. Missing cardinalities inherit from the parent. "
          : "Package snapshot. "}
        Must Support is distinct from minimum cardinality. Bindings are shown
        for review only.
      </small>
      <div className="pe-table">
        <table>
          <thead>
            <tr>
              <th>Path / slice</th>
              <th>Min..max</th>
              <th>Type</th>
              <th>Binding / invariant keys</th>
            </tr>
          </thead>
          <tbody>
            {matches.slice(0, limit).map((e, i) => (
              <tr key={i}>
                <td>
                  <code>{e.id || e.path}</code>
                  {e.mustSupport && (
                    <span className="pe-chip">Must Support</span>
                  )}
                  {e.sliceName && <small>Slice · {e.sliceName}</small>}
                  {e.slicing && (
                    <small>
                      Slicing · {e.slicing.rules ?? "inherited"}
                      {(e.slicing.discriminator ?? []).map((d, i) => (
                        <small key={i}>
                          {d.type} · {d.path}
                        </small>
                      ))}
                    </small>
                  )}
                </td>
                <td>
                  <code>
                    {e.min ?? "–"}..{e.max ?? "–"}
                  </code>
                </td>
                <td>{e.type?.map((t) => t.code).join(", ") || "—"}</td>
                <td>
                  {e.binding && (
                    <small>
                      <b>{e.binding.strength}</b> {e.binding.valueSet}
                    </small>
                  )}
                  {e.constraint?.map((c, k) => (
                    <code className="pe-invariant" key={k} title={c.severity}>
                      {c.key}
                    </code>
                  ))}
                  {!e.binding && !e.constraint?.length && "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!matches.length && <p>No matching paths.</p>}
        {limit < matches.length && (
          <button className="minor" onClick={() => show(limit + 60)}>
            Show more · {matches.length - limit} remaining
          </button>
        )}
      </div>
    </>
  );
}

function ProfileDetails({
  p,
  pkg,
  local,
}: {
  p: ProfileInfo;
  pkg?: PackageInfo;
  local?: Derived;
}) {
  const [open, toggle] = useState(false);
  const [sections, set] = useState<Sections>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!open || sections || !pkg) return;
    let live = true;
    fail(false);
    inspectDefinition(pkg, p.url).then(
      (result) => {
        if (live) set(result);
      },
      () => {
        if (live) fail(true);
      }
    );
    return () => {
      live = false;
    };
  }, [open, sections, pkg, p.url]);
  const child = local && derivedDefinition(local);
  const content = child ?? sections;
  return (
    <details onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        {local ? "Local profile" : p.version ?? "Profile"} · {p.required.length}{" "}
        required paths · Inspect constraints
      </summary>
      {pkg && (
        <small>
          {pkg.name} · {pkg.version}
        </small>
      )}
      {p.base && <p>Parent · {p.base}</p>}
      {child && (
        <button
          className="minor"
          onClick={() =>
            saveJson(
              JSON.stringify(child, null, 2),
              "StructureDefinition-" + child.name + ".json"
            )
          }
        >
          <Download />
          Export StructureDefinition
        </button>
      )}
      {open &&
        (content ? (
          <ElementTable sections={content} />
        ) : failed || !pkg ? (
          <p>Cannot load this definition.</p>
        ) : (
          <p>Reading definition…</p>
        ))}
    </details>
  );
}

export function ProfileEditor({
  input,
  policy,
  onChange,
  linked,
  disabled,
  close,
  fields,
  initialType,
  groups: sourceGroups,
  source,
  declare,
}: Props) {
  const groups = useMemo(
    () => sourceGroups ?? completeness(input, false),
    [input, sourceGroups]
  );
  const [fieldDraft, setFields] = useState(fields);
  const [fieldType, pickType] = useState(initialType);
  const [declareProfiles, setDeclare] = useState(!!declare);
  const q = useEditorQuery();
  const [live, showLive] = useState(q.has("live"));
  const [addingIG, showIG] = useState(false);
  const importer = useRef<HTMLInputElement>(null);
  const [table, showTable] = useState(false);
  const [draft, set] = useState(policy ?? blank),
    [tab, go] = useState(initialType && groups.length ? 6 : 5),
    [busy, loading] = useState(""),
    [error, warn] = useState(""),
    [type, filter] = useState(""),
    [query, search] = useState(""),
    [active, edit] = useState(""),
    [derive, choose] = useState(""),
    [result, preview] = useState<ProfileResult>();
  function update(next: Partial<Policy>) {
    set({ ...draft, ...next });
    liveWarn(false);
    preview(undefined);
    warn("");
  }
  const catalog = useMemo(
    () => draft.packages.flatMap((p) => p.profiles),
    [draft.packages]
  );
  const owner = useMemo(
    () =>
      new Map(
        draft.packages.flatMap((pkg) =>
          pkg.profiles.map((p) => [p, pkg] as const)
        )
      ),
    [draft.packages]
  );
  const profiles: ProfileInfo[] = [...draft.derived, ...catalog];
  const known = new Set(profiles.map((p) => p.url));
  const types = [...new Set(profiles.map((p) => p.type))].sort();
  const filtered = profiles.filter(
    (p) =>
      (!type || type === p.type) &&
      (p.type + " " + p.name + " " + p.url)
        .toLowerCase()
        .includes(query.trim().toLowerCase())
  );
  const suggestions = useMemo(
    () => suggestRules(draft.packages),
    [draft.packages]
  );
  const presets = suggestions.filter(
    (s) => !draft.rules.some((r) => r.profile === s.profile)
  );
  function ruleFor(p: ProfileInfo): Decision {
    const suggested = suggestions.find((s) => s.profile === p.url);
    return {
      id: uid(),
      profile: p.url,
      type: p.type,
      label: p.name,
      enabled: true,
      expression: suggested?.expression ?? "true",
      group: suggested?.group ?? "specific",
    };
  }
  const conditions = draft.conditions ?? [];
  const issue = conditions.some(
    (c) => !conditionName.safeParse(c.name).success || !c.expression.trim()
  )
    ? "Conditions require a FHIRPath expression and a name starting with a letter or underscore, followed by letters, digits or underscores."
    : new Set(conditions.map((c) => c.name)).size !== conditions.length
    ? "Use unique condition names."
    : draft.rules.some(
        (r) =>
          r.condition !== undefined &&
          !conditions.some((c) => c.name === r.condition)
      )
    ? "A rule references a missing condition. Restore the condition or select a different one."
    : known.size !== profiles.length
    ? "Duplicate canonical URLs. Load a single version per profile."
    : draft.derived.some(
        (d) =>
          d.base.split("|")[0] !==
            "http://hl7.org/fhir/StructureDefinition/" + d.type &&
          !profiles.some(
            (p) => p.url === d.base.split("|")[0] && p.type === d.type
          )
      )
    ? "Attach the parent package for derived profiles."
    : draft.rules.some(
        (r) => !profiles.some((p) => p.url === r.profile && p.type === r.type)
      )
    ? "Some rules reference missing profiles. Restore the packages or remove these rules."
    : fieldDraft && !fieldDraft.rules.some((r) => r.enabled)
    ? "Include at least one resource type in Fields."
    : draft.rules.some((r) => r.enabled && !r.expression.trim())
    ? "Enter a FHIRPath condition for each active profile or skip it."
    : draft.rules.some((r) => !r.label.trim())
    ? "Give each rule a name in Advanced rules."
    : "";
  async function attach(items: (File | Uint8Array)[]) {
    loading("Reading packages…");
    warn("");
    try {
      const next = [...draft.packages];
      for (const item of items) {
        const pkg = await readIG(
          item instanceof Uint8Array
            ? item
            : new Uint8Array(await item.arrayBuffer())
        );
        if (!next.some((x) => x.hash === pkg.hash)) next.push(pkg);
      }
      if (next.length === draft.packages.length)
        warn("That package is already attached.");
      else {
        update({ packages: next });
        showIG(false);
      }
    } catch {
      warn(
        "Could not load the selection. Check that each archive is a supported R4 IG package."
      );
    } finally {
      loading("");
    }
  }
  function addRules(rules: Decision[], derived = draft.derived) {
    update({ rules: [...draft.rules, ...rules], derived });
    showTable(true);
    edit(rules[0].id);
    go(2);
    choose("");
  }
  function patchRule(i: number, v: Partial<Decision>) {
    update({
      rules: draft.rules.map((r, j) => (i === j ? { ...r, ...v } : r)),
    });
  }
  function move(i: number, j: number) {
    const next = [...draft.rules];
    [next[i], next[j]] = [next[j], next[i]];
    update({ rules: next });
  }
  async function simulate() {
    loading("Validating…");
    warn("");
    try {
      preview(await checkProfiles(input, draft));
      go(3);
    } catch {
      warn(
        "Cannot simulate. Check the FHIR input, profile dependencies, rule syntax and derived paths."
      );
    } finally {
      loading("");
    }
  }
  const [liveError, liveWarn] = useState(false);
  const count = Array.isArray(input)
    ? input.length
    : (input as { entry?: unknown[] })?.entry?.length ?? 1;
  const auto = count <= 200;
  useEffect(() => {
    preview(undefined);
    liveWarn(false);
  }, [input]);
  useEffect(() => {
    if (
      (tab !== 2 && tab !== 4 && tab !== 5) ||
      input == null ||
      !auto ||
      !draft.rules.length ||
      issue ||
      result ||
      busy
    )
      return;
    let cancelled = false;
    const timer = setTimeout(() => {
      checkProfiles(input, draft).then(
        (r) => {
          if (!cancelled) preview(r);
        },
        () => {
          if (!cancelled) liveWarn(true);
        }
      );
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tab, input, auto, draft, issue, result, busy]);
  const tabs = ["Guides", "Profiles", "Decisions", "Simulation", "Conditions"];

  const locked = !!busy || disabled;
  const quick = !locked && presets.length > 0 && (
    <button
      className="minor"
      onClick={() => addRules(presets.map((rule) => ({ ...rule, id: uid() })))}
    >
      <Plus />
      US Core presets · {presets.length}
    </button>
  );
  const packageInput = (
    <label
      className="cb-upload"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (!locked && e.dataTransfer.files.length)
          void attach(Array.from(e.dataTransfer.files));
      }}
    >
      <span>Drop R4 packages here or choose .tgz files</span>
      <input
        type="file"
        multiple
        disabled={locked}
        aria-label="IG packages"
        accept=".tgz,.gz"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) void attach(files);
        }}
      />
    </label>
  );
  return (
    <section
      className={"pe-modal cb-screen" + (tab === 5 ? " cb-profiles" : "")}
      aria-label="Data contract"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="cb-top">
        <div className="cb-title">
          <h2>Data contract</h2>
          <small>
            {source || (sourceGroups ? "Source snapshot" : "FHIR R4")}
          </small>
        </div>
        <nav aria-label="Contract views">
          <button aria-pressed={tab === 5} onClick={() => go(5)}>
            Profiles
          </button>
          <button
            aria-pressed={tab === 6}
            disabled={!groups.length}
            onClick={() => go(6)}
          >
            Fields
          </button>
          <button aria-pressed={tab === 3} onClick={() => go(3)}>
            Results {result ? "· " + (result.valid ? "Passed" : "Review") : ""}
          </button>
          <select
            aria-label="More contract tools"
            value={[0, 1, 2, 4].includes(tab) ? tab : ""}
            onChange={(e) => {
              if (e.target.value === "live") showLive(!live);
              else go(Number(e.target.value));
            }}
          >
            <option value="" disabled>
              More
            </option>
            {[0, 1, 2, 4].map((i) => (
              <option key={i} value={i}>
                {i === 1
                  ? "Profile catalog"
                  : i === 2
                  ? "Advanced rules"
                  : tabs[i]}
              </option>
            ))}
            <option value="live">{live ? "Hide" : "Show"} Live MCP</option>
          </select>
        </nav>
        <button
          title="Back to pipeline"
          aria-label="Close contract"
          onClick={close}
        >
          <X />
        </button>
      </div>
      <input
        type="file"
        hidden
        ref={importer}
        accept=".json"
        aria-label="Import policy JSON"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          loading("Reading rules…");
          try {
            update(restore(await file.text(), draft.packages));
            edit("");
            choose("");
            filter("");
            search("");
            go(2);
          } catch {
            warn(
              "Check the policy JSON and attach all matching IG packages first. Package hashes must match."
            );
          } finally {
            loading("");
          }
        }}
      />
      {live && (
        <LiveDecisions
          policy={draft}
          input={input}
          onChange={update}
          disabled={locked}
        />
      )}
      {tab === 6 && groups.length > 0 && (
        <ContractEditor
          key={fieldType}
          groups={groups}
          initialType={fieldType}
          disabled={locked}
          config={fieldDraft}
          ig={linked}
          policy={draft}
          onChange={setFields}
        />
      )}
      <div className="pe-page" hidden={tab === 6} key={tab}>
        {tab === 5 && (
          <ContractBoard
            groups={groups}
            policy={draft}
            profiles={profiles}
            suggestions={suggestions}
            result={result}
            locked={locked}
            linked={!!linked && !draft.packages.some((p) => p.bytes === linked)}
            attach={() => {
              showIG(!addingIG);
              warn("");
            }}
            upload={addingIG ? packageInput : null}
            useLinked={() => linked && attach([linked])}
            update={update}
            advanced={() => go(0)}
            simulate={() => go(3)}
            fields={(type) => {
              pickType(type);
              go(6);
            }}
            add={(p) => {
              const r = ruleFor(p);
              if (
                !suggestions.some((s) => s.profile === p.url) &&
                draft.rules.some((x) => x.type === p.type && x.enabled)
              )
                r.expression = "";
              update({ rules: [...draft.rules, r] });
            }}
          />
        )}

        <fieldset
          disabled={locked && tab !== 1}
          style={{ border: 0, minWidth: 0, padding: 0, margin: 0 }}
        >
          {tab === 0 && (
            <>
              <div className="pe-card">
                <div className="pe-row">
                  <div className="pe-grow">
                    <h3>Implementation guides</h3>
                    <small>
                      Attach R4 .tgz files including dependencies. Rules export
                      separately from package bytes.
                    </small>
                  </div>
                  {linked && (
                    <button className="minor" onClick={() => attach([linked])}>
                      Use linked IG
                    </button>
                  )}
                  {packageInput}
                </div>
              </div>
              <div className="pe-row pe-card">
                <button
                  className="minor"
                  disabled={!!busy || !!issue}
                  onClick={() => download(resolveConditions(draft))}
                >
                  <Download />
                  Export rules
                </button>
                <button
                  className="minor"
                  disabled={locked}
                  onClick={() => importer.current?.click()}
                >
                  <Upload />
                  Import rules
                </button>
                {draft.packages.length > 0 && (
                  <DependencyPicker policy={draft} save={update} />
                )}
              </div>
              {!draft.packages.length && (
                <div className="pe-empty">
                  <PackageOpen size={32} />
                  <h3>Start with an IG</h3>
                  <p>
                    Pick one or more archives to browse profiles and set
                    conditions by resource type.
                  </p>
                </div>
              )}
              {profiles.length > 0 && (
                <div className="pe-row pe-card">
                  <div className="pe-grow">
                    <b>{profiles.length} profiles</b> across {types.length}{" "}
                    resource types
                  </div>
                  {quick}
                  <button className="minor" onClick={() => go(1)}>
                    Browse profiles
                  </button>
                </div>
              )}
              {draft.packages.map((pkg) => (
                <div key={pkg.hash} className="pe-card">
                  <div className="pe-row">
                    <PackageOpen size={20} />
                    <b>{pkg.name}</b>
                    <span className="pe-chip">{pkg.version}</span>
                    <span className="pe-grow">
                      {pkg.profiles.length} profiles
                    </span>
                    <button
                      aria-label={"Remove " + pkg.name}
                      onClick={() => {
                        update({
                          packages: draft.packages.filter((p) => p !== pkg),
                        });
                        filter("");
                      }}
                    >
                      <Trash2 />
                    </button>
                  </div>
                  <details>
                    <summary>Dependencies and hash</summary>
                    {Object.entries(pkg.dependencies).map(([name, version]) => (
                      <p key={name}>
                        {name} · {version} ·{" "}
                        {name === "hl7.fhir.r4.core" && version === "4.0.1"
                          ? "Built in"
                          : draft.packages.some(
                              (p) => p.name === name && p.version === version
                            )
                          ? "Attached"
                          : "Not attached"}
                      </p>
                    ))}
                    <code>{pkg.hash}</code>
                  </details>
                </div>
              ))}
            </>
          )}
          {tab === 1 && (
            <>
              <div className="pe-card pe-row">
                <input
                  className="pe-grow"
                  aria-label="Search profiles"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  placeholder="Search by name or canonical"
                />
                <select
                  aria-label="Resource type"
                  value={type}
                  onChange={(e) => filter(e.target.value)}
                >
                  <option value="">All types</option>
                  {types.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
                <small>{filtered.length} profiles</small>
                {quick}
              </div>
              {!profiles.length ? (
                <button className="minor" onClick={() => go(0)}>
                  Attach an IG first
                </button>
              ) : !filtered.length ? (
                <p>No matching profiles.</p>
              ) : null}
              {filtered.map((p, i) => {
                const local = draft.derived.find((d) => d === p);
                const pkg = owner.get(p);
                return (
                  <div
                    className="pe-card"
                    key={(pkg?.hash ?? "local") + p.url + i}
                  >
                    <div className="pe-row">
                      <span className="pe-chip">{p.type}</span>
                      <div className="pe-grow">
                        <b>{p.name}</b>
                        <br />
                        <code>{p.url}</code>
                      </div>
                      {local ? (
                        <button
                          aria-label={"Remove " + p.name}
                          disabled={
                            locked ||
                            draft.rules.some((r) => r.profile === p.url)
                          }
                          title="Remove rules using this profile first"
                          onClick={() =>
                            update({
                              derived: draft.derived.filter(
                                (d) => d.url !== p.url
                              ),
                            })
                          }
                        >
                          <Trash2 />
                        </button>
                      ) : (
                        <button
                          className="minor"
                          disabled={locked}
                          onClick={() => choose(derive === p.url ? "" : p.url)}
                        >
                          Derive
                        </button>
                      )}
                      <button
                        className="minor"
                        disabled={locked}
                        onClick={() => addRules([ruleFor(p)])}
                      >
                        <Plus />
                        Add rule
                      </button>
                    </div>
                    <ProfileDetails p={p} pkg={pkg} local={local} />
                    {derive === p.url && !local && !locked && (
                      <Derive
                        profile={p}
                        known={known}
                        cancel={() => choose("")}
                        add={(d) =>
                          addRules(
                            [
                              {
                                ...ruleFor(p),
                                label: d.name,
                                profile: d.url,
                                group: "common",
                              },
                            ],
                            [...draft.derived, d]
                          )
                        }
                      />
                    )}
                  </div>
                );
              })}
            </>
          )}
          {tab === 4 && (
            <ConditionLibrary
              disabled={locked}
              draft={draft}
              update={update}
              result={result}
              openRule={(id) => {
                showTable(true);
                edit(id);
                go(2);
              }}
            />
          )}
          {tab === 2 && (
            <>
              <div className="pe-card pe-controls">
                <div className="pe-row">
                  <label className="pe-choice">
                    On overlap
                    <select
                      value={draft.mode}
                      onChange={(e) =>
                        update({ mode: e.target.value as Policy["mode"] })
                      }
                    >
                      <option value="unique">Unique · flag overlaps</option>
                      <option value="collect">
                        Collect · apply all matches
                      </option>
                      <option value="first">First · prefer higher rows</option>
                    </select>
                  </label>
                  <label className="pe-choice">
                    <input
                      type="checkbox"
                      checked={draft.strict}
                      onChange={(e) => update({ strict: e.target.checked })}
                    />
                    Require a specialized profile
                  </label>
                  <span className="pe-grow" />
                  {quick}
                  <button
                    className="minor"
                    onClick={() => go(profiles.length ? 1 : 0)}
                  >
                    <Plus />
                    {profiles.length ? "New rule" : "Add packages"}
                  </button>
                </div>
                <details>
                  <summary>How selection works · Base R4 always runs</summary>
                  Common profiles always apply when matched. Fallback rules run
                  if no specific rule matches. Strict selection covers types
                  with enabled rules.
                </details>
              </div>
              {!draft.rules.length && (
                <div className="pe-empty">
                  <GitBranch size={32} />
                  <h3>No assignments yet</h3>
                  <p>
                    Choose a profile to create a conditional validation rule.
                  </p>
                </div>
              )}
              {!!draft.rules.length && (
                <>
                  <div className="pe-live" aria-live="polite">
                    <div className="pe-map-types">
                      <button
                        aria-pressed={!table}
                        onClick={() => showTable(false)}
                      >
                        Routing map
                      </button>
                      <button
                        aria-pressed={table}
                        onClick={() => showTable(true)}
                      >
                        Decision table
                      </button>
                    </div>
                    {result ? (
                      <>
                        <span>{result.checked} checked</span>
                        <span>{result.assignments} assigned</span>
                        <span className={result.conflicts ? "pe-invalid" : ""}>
                          {result.conflicts}{" "}
                          {result.conflicts === 1 ? "conflict" : "conflicts"}
                        </span>
                        <span>{result.unmatched} unmatched</span>
                        <span
                          className={result.profileFailed ? "pe-invalid" : ""}
                        >
                          {result.profileFailed} failed IG
                        </span>
                      </>
                    ) : (
                      <span>
                        {input == null
                          ? "Run the source first"
                          : issue || liveError
                          ? "Check conditions and profile dependencies"
                          : auto
                          ? "Checking draft…"
                          : "Select Simulate for large inputs"}
                      </span>
                    )}
                  </div>
                  {!table && (
                    <RouteMap
                      draft={draft}
                      result={result}
                      disabled={locked}
                      profiles={profiles}
                      patch={patchRule}
                      update={update}
                      edit={(rule) => {
                        edit(rule.id);
                        showTable(true);
                      }}
                    />
                  )}
                  {table &&
                    result?.issues
                      .filter((x) => x.code === "CONFLICT")
                      .map((x, i) => (
                        <div key={i} className="pe-note pe-alert">
                          {x.count} overlapping ·{" "}
                          {x.rules
                            .map(
                              (id) =>
                                draft.rules.find((r) => r.id === id)?.label ??
                                id
                            )
                            .join(" + ")}{" "}
                          · No specialized profile assigned for this overlap.
                        </div>
                      ))}
                  {table && (
                    <div className="pe-decision-grid pe-decision-head">
                      <span>#</span>
                      <div style={{ justifyContent: "start" }}>
                        Target profile
                      </div>
                      <div style={{ justifyContent: "start" }}>
                        When · FHIRPath
                      </div>
                      <span>Matched</span>
                      <span>Assigned</span>
                      <span>Failed</span>
                      <span>Priority / Edit</span>
                    </div>
                  )}
                </>
              )}
              {table &&
                draft.rules.map((r, i) => {
                  const stat = result?.routes.find((v) => v.id === r.id);
                  const patch = (v: Partial<Decision>) => patchRule(i, v);
                  return (
                    <div className="pe-card pe-rule" key={r.id}>
                      <div className="pe-decision-grid">
                        <input
                          type="checkbox"
                          aria-label={"Enable " + r.label}
                          checked={r.enabled}
                          onChange={(e) => patch({ enabled: e.target.checked })}
                        />
                        <button
                          title={r.profile}
                          aria-expanded={active === r.id}
                          onClick={() => edit(active === r.id ? "" : r.id)}
                        >
                          <b>
                            {i + 1}. {r.label}
                          </b>
                          <small>
                            {r.type} · {r.group}
                          </small>
                        </button>
                        <button
                          title={
                            conditions.find((c) => c.name === r.condition)
                              ?.expression ?? r.expression
                          }
                          onClick={() => edit(active === r.id ? "" : r.id)}
                        >
                          <code>
                            {r.condition ??
                              (r.expression === "true"
                                ? "All records"
                                : r.expression)}
                          </code>
                          <small>{r.condition ? "Shared" : "Inline"}</small>
                        </button>
                        <span data-label="Match" className="pe-count">
                          {stat?.matched ?? "—"}
                        </span>
                        <span
                          data-label="Assign"
                          className={
                            "pe-count " +
                            (stat && stat.matched > stat.assigned
                              ? "pe-skip"
                              : stat?.assigned
                              ? "pe-positive"
                              : "")
                          }
                          title={
                            stat && stat.matched > stat.assigned
                              ? stat.matched -
                                stat.assigned +
                                " skipped by priority or conflict"
                              : ""
                          }
                        >
                          {stat?.assigned ?? "—"}
                        </span>
                        <span
                          data-label="Fail"
                          className={
                            "pe-count " + (stat?.failed ? "pe-negative" : "")
                          }
                        >
                          {stat?.failed ?? "—"}
                        </span>
                        <div>
                          <button
                            aria-label="Move up"
                            disabled={i === 0}
                            onClick={() => move(i, i - 1)}
                          >
                            <ArrowUp />
                          </button>
                          <button
                            aria-label="Move down"
                            disabled={i === draft.rules.length - 1}
                            onClick={() => move(i, i + 1)}
                          >
                            <ArrowDown />
                          </button>
                          <button
                            aria-label={"Delete " + r.label}
                            onClick={() =>
                              update({
                                rules: draft.rules.filter((x) => x !== r),
                              })
                            }
                          >
                            <Trash2 />
                          </button>
                          <button
                            aria-label={"Edit " + r.label}
                            onClick={() => edit(active === r.id ? "" : r.id)}
                          >
                            {active === r.id ? <ChevronUp /> : <ChevronDown />}
                          </button>
                        </div>
                      </div>
                      {active === r.id && (
                        <div className="pe-rule-body">
                          <div className="pe-grid">
                            <label className="pe-cell">
                              Rule name
                              <input
                                value={r.label}
                                onChange={(e) =>
                                  patch({ label: e.target.value })
                                }
                              />
                            </label>
                            <label className="pe-cell">
                              Group
                              <select
                                value={r.group}
                                onChange={(e) =>
                                  patch({
                                    group: e.target.value as Decision["group"],
                                  })
                                }
                              >
                                <option value="common">Common</option>
                                <option value="specific">Specific</option>
                                <option value="fallback">Fallback</option>
                              </select>
                            </label>
                            <label className="pe-cell">
                              Target profile
                              <select
                                title={r.profile}
                                value={r.profile}
                                onChange={(e) =>
                                  patch({ profile: e.target.value })
                                }
                              >
                                {!known.has(r.profile) && (
                                  <option value={r.profile}>
                                    Missing profile
                                  </option>
                                )}
                                {profiles
                                  .filter((p) => p.type === r.type)
                                  .map((p, j) => (
                                    <option value={p.url} key={j}>
                                      {p.name}
                                    </option>
                                  ))}
                              </select>
                            </label>
                          </div>
                          <div className="pe-row">
                            <label className="pe-cell pe-grow">
                              Condition
                              <select
                                value={r.condition ?? ""}
                                onChange={(e) => {
                                  const c = conditions.find(
                                    (c) => c.name === e.target.value
                                  );
                                  patch({
                                    condition: c?.name,
                                    expression: c?.expression ?? r.expression,
                                  });
                                }}
                              >
                                <option value="">Inline FHIRPath</option>
                                {conditions.map((c, k) => (
                                  <option key={k} value={c.name}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <button className="minor" onClick={() => go(4)}>
                              Condition library
                            </button>
                            {!r.condition && (
                              <button
                                className="minor"
                                disabled={!r.expression.trim()}
                                onClick={() => {
                                  let n = conditions.length + 1;
                                  while (
                                    conditions.some(
                                      (c) => c.name === "Condition" + n
                                    )
                                  )
                                    n++;
                                  const name = "Condition" + n;
                                  update({
                                    conditions: [
                                      ...conditions,
                                      { name, expression: r.expression },
                                    ],
                                    rules: draft.rules.map((x) =>
                                      x === r ? { ...r, condition: name } : x
                                    ),
                                  });
                                  go(4);
                                }}
                              >
                                Save as condition
                              </button>
                            )}
                          </div>
                          {r.condition ? (
                            <div className="pe-note">
                              <code>
                                {
                                  conditions.find((c) => c.name === r.condition)
                                    ?.expression
                                }
                              </code>
                            </div>
                          ) : (
                            <Condition
                              disabled={locked}
                              rule={r}
                              patch={patch}
                            />
                          )}
                          <code>{r.profile}</code>
                        </div>
                      )}
                    </div>
                  );
                })}
            </>
          )}
        </fieldset>
        {tab === 3 &&
          (result ? (
            <>
              <div className="pe-grid">
                {(
                  [
                    ["R4 failures", result.baseFailed],
                    ["Profile failures", result.profileFailed],
                    ["Assignments", result.assignments],
                    ["Conflicts", result.conflicts],
                    ["Unmatched", result.unmatched],
                  ] as const
                ).map(([title, value]) => (
                  <div key={title} className="pe-kpi">
                    <small>{title}</small>
                    <strong
                      className={
                        value && title !== "Assignments" ? "pe-invalid" : ""
                      }
                    >
                      {value.toLocaleString()}
                    </strong>
                  </div>
                ))}
              </div>
              <ProfileReport result={result} />
              <div className="pe-card">
                <h3>Decision trace</h3>
                <p>
                  Select a rule to inspect the expression. Matched resources may
                  be unassigned due to priority or conflicts.
                </p>
                {result.routes.map((route) => (
                  <button
                    key={route.id}
                    className="pe-trace"
                    onClick={() => {
                      showTable(true);
                      edit(route.id);
                      go(2);
                    }}
                  >
                    <span className="pe-grow">
                      <b>{route.label}</b>
                      <small>
                        {route.type} · {route.enabled ? route.group : "Off"}
                      </small>
                    </span>
                    <span>{route.matched.toLocaleString()} matched</span>
                    <span>{route.assigned.toLocaleString()} assigned</span>
                    <span className={route.failed ? "pe-invalid" : ""}>
                      {route.failed.toLocaleString()} failed
                    </span>
                  </button>
                ))}
                {!result.routes.length && (
                  <p>Base R4 only. Add rules to test profile assignments.</p>
                )}
              </div>
              {result.warnings.map((w, i) => (
                <div className="pe-note pe-alert" key={i}>
                  {w}
                </div>
              ))}
            </>
          ) : (
            <div className="pe-empty">
              <ClipboardCheck size={32} />
              <h3>Test the draft contract</h3>
              <p>
                {input == null
                  ? "Select an input and run the source first."
                  : "Run simulation to check base R4, assigned profiles and overlap counts."}
              </p>
            </div>
          ))}
      </div>
      {(error || issue) && (
        <div className="pe-note pe-alert" role="alert">
          {error || issue}
        </div>
      )}
      <div className="pe-bar cb-footer">
        <span className="pe-grow" role="status">
          {fieldDraft !== fields && !disabled && "Fields changed · "}
          {busy ||
            (disabled
              ? "Read only"
              : input == null
              ? "Select a file to test rules"
              : liveError
              ? "Check rule syntax or IG dependencies"
              : result
              ? result.checked.toLocaleString() +
                " checked · " +
                result.assignments.toLocaleString() +
                " assignments · " +
                result.conflicts +
                (result.conflicts === 1 ? " conflict" : " conflicts")
              : fieldDraft
              ? "Field selection locked on save"
              : "Base FHIR R4 always runs")}
        </span>
        {draft.rules.some((r) => r.enabled) && (
          <label>
            <input
              type="checkbox"
              checked={declareProfiles}
              disabled={locked}
              onChange={(e) => setDeclare(e.target.checked)}
            />{" "}
            Write meta.profile
          </label>
        )}
        <button
          className="minor"
          disabled={!!busy || !!issue || input == null}
          onClick={simulate}
        >
          <Play />
          Test rules
        </button>
        {!disabled && (
          <button
            className="primary"
            disabled={!!busy || !!issue}
            onClick={() => {
              onChange(resolveConditions(draft), fieldDraft, declareProfiles);
              close();
            }}
          >
            Save contract
          </button>
        )}
      </div>
    </section>
  );
}
