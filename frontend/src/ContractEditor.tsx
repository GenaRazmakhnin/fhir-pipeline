import { useEffect, useMemo, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { type Group } from "./completeness";
import {
  changeRule,
  requiredGaps,
  fixed,
  makeRule,
  type Rule,
  type ContractConfig,
  type Preset,
} from "./contract";
import "./contract.css";

type Props = {
  disabled: boolean;
  initialType?: string;

  config?: ContractConfig;
  onChange: (c: ContractConfig) => void;

  policy?: import("./profileTypes").Policy;
  ig?: Uint8Array;
};
type Profile = { url: string; name: string; type: string; required: string[] };
type Elements = { element?: { path: string; id?: string; min?: number }[] };
async function readProfiles(ig: Uint8Array): Promise<Profile[]> {
  const [api, wasm] = await Promise.all([
    import("@octofhir/wasm-r4"),
    import("@octofhir/wasm-r4/octofhir_wasm_bg.wasm?url"),
  ]);
  await api.default({ module_or_path: wasm.default });
  const resources = api.readPackage(ig).resources as {
    resourceType: string;
    kind: string;
    type: string;
    url: string;
    name: string;
    snapshot?: Elements;
    differential?: Elements;
  }[];
  return resources
    .filter(
      (r) => r.resourceType === "StructureDefinition" && r.kind === "resource"
    )
    .map((r) => {
      // A minimum under an optional parent does not require that parent.
      const paths = new Set(
        (r.snapshot?.element ?? r.differential?.element ?? [])
          .filter(
            (e) =>
              e.min &&
              e.min > 0 &&
              !e.id?.includes(":") &&
              e.path?.startsWith(r.type + ".") &&
              !/^Bundle\.entry(\.|$)/.test(e.path) &&
              !e.path.includes("[")
          )
          .map((e) => e.path.slice(r.type.length + 1))
      );
      const required = [...paths].filter((p) =>
        p
          .split(".")
          .every((_, i, parts) => paths.has(parts.slice(0, i + 1).join(".")))
      );
      return { name: r.name, type: r.type, url: r.url, required };
    })
    .filter((r) => r.required.length);
}

export default function ContractEditor({
  groups,
  initialType,
  disabled,
  config,
  ig,
  policy,
  onChange,
}: Props & { groups: Group[] }) {
  const [draft, setDraft] = useState(() =>
    groups.map(
      (g) =>
        config?.rules.find((r) => r.type === g.type) ?? {
          ...makeRule(g),
          enabled: !config || g.type === "Bundle",
        }
    )
  );
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      groups.some((g) => g.type === initialType)
        ? groups.findIndex((g) => g.type === initialType)
        : groups.findIndex((g) => g.type !== "Bundle")
    )
  );
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Profile[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!ig) return;
    let live = true;
    readProfiles(ig).then(
      (items) => {
        if (live) setOptions(items);
      },
      () => {
        if (live) setError(true);
      }
    );
    return () => {
      live = false;
    };
  }, [ig]);
  const group = groups[index],
    rule = draft[index];
  const update = (next: Rule) => {
    const changed = draft.map((r, i) => (i === index ? next : r));
    setDraft(changed);
    save(changed);
  };
  const fields = new Map(group.fields.map((f) => [f.path, f.present]));
  const missing = rule.required.reduce(
    (n, path) => n + group.total - (fields.get(path) ?? 0),
    0
  );
  const choices = useMemo(() => {
    const seen = new Map<string, Profile>();
    for (const item of [
      ...options,
      ...(policy?.packages.flatMap((p) => p.profiles) ?? []),
      ...(policy?.derived ?? []),
    ]) {
      if (item.type !== group.type) continue;
      const required = item.required.filter(
        (path) => group.type !== "Bundle" || !/^entry(\.|$)/.test(path)
      );
      if (required.length) seen.set(item.url, { ...item, required });
    }
    return Array.from(seen.values());
  }, [options, policy, group.type]);
  const [preview, compare] = useState("");
  const profile = choices.find((p) => p.url === preview);
  const gaps = profile ? requiredGaps(group, profile.required) : [];
  const paths = [
    ...new Set([
      ...fields.keys(),
      ...rule.known,
      ...rule.pass,
      ...(profile?.required ?? []),
    ]),
  ]
    .sort()
    .filter((path) => path.toLowerCase().includes(query.trim().toLowerCase()));
  const presets: Preset[] = ["All fields", "100% filled", "Above 90%"];
  function save(updated: Rule[]) {
    const rules = updated.map((r, i) => ({
      ...r,
      known: [
        ...new Set([
          ...r.known,
          ...groups[i].fields.map((f) => f.path),
          ...r.pass,
        ]),
      ],
    }));
    onChange({
      rules: [
        ...rules,
        ...(config?.rules ?? []).filter(
          (r) => !rules.some((d) => r.type === d.type)
        ),
      ],
    });
  }
  return (
    <section className="contract-modal cb-fields" aria-label="Field selection">
      <div className="contract-grid">
        <nav>
          {groups.map((g, i) => (
            <button
              key={g.type}
              aria-pressed={index === i}
              onClick={() => {
                setIndex(i);
                compare("");
                setQuery("");
              }}
            >
              {g.type}
              <small>
                {draft[i].enabled ? g.total.toLocaleString() : "Off"}
              </small>
            </button>
          ))}
        </nav>
        <section>
          <div className="contract-line">
            <strong>
              {group.type} · {group.total.toLocaleString()} records
            </strong>
            {group.type !== "Bundle" && (
              <label>
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={rule.enabled}
                  onChange={(e) =>
                    update({ ...rule, enabled: e.target.checked })
                  }
                />{" "}
                Include type
              </label>
            )}
          </div>
          {!rule.enabled ? (
            <div className="contract-disabled">
              <b>{group.type} is outside the current contract</b>
              <p>
                Enable “Include type” to review {group.fields.length} observed
                fields. This only edits the draft.
              </p>
              <p>
                Excluded records are dropped from arrays and collection Bundles.
                A required container or embedded resource blocks the run.
              </p>
            </div>
          ) : (
            <>
              <div className="contract-tools">
                {presets.map((p) => (
                  <button
                    className="minor"
                    key={p}
                    disabled={disabled}
                    onClick={() => update(makeRule(group, p))}
                  >
                    {p}
                  </button>
                ))}
                {choices.length > 0 && (
                  <select
                    aria-label="Compare profile minimums"
                    value={preview}
                    onChange={(e) => {
                      compare(e.target.value);
                      setQuery("");
                    }}
                  >
                    <option value="">Compare IG minimums</option>
                    {choices.map((p) => (
                      <option key={p.url} value={p.url}>
                        {p.name} · {p.required.length} required
                      </option>
                    ))}
                  </select>
                )}
                <input
                  placeholder="Filter or add path"
                  aria-label="Filter paths"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query.trim() &&
                  !paths.includes(query.trim()) &&
                  !["resourceType", "entry"].includes(query.trim()) &&
                  /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(
                    query.trim()
                  ) && (
                    <button
                      className="minor"
                      onClick={() =>
                        update(changeRule(rule, query.trim(), "required", true))
                      }
                      disabled={disabled}
                    >
                      Require this path
                    </button>
                  )}
              </div>
              {profile && (
                <div className="contract-minimums">
                  <div>
                    <b>
                      {profile.name} · {gaps.length} of{" "}
                      {profile.required.length} required paths have gaps
                    </b>
                    <p>
                      Compared across all {group.type} records before routing.
                      Only unconditional minimums are checked.
                    </p>
                  </div>
                  <button
                    className="minor"
                    onClick={() =>
                      update(makeRule(group, "IG required", profile.required))
                    }
                    disabled={disabled}
                  >
                    Replace selection with minimums
                  </button>
                  {!!gaps.length && (
                    <div className="contract-gap-list">
                      {gaps.map((gap) => (
                        <button
                          key={gap.path}
                          onClick={() => setQuery(gap.path)}
                        >
                          {gap.path} · {gap.missing.toLocaleString()} missing
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {error && <p>Could not read profile rules from the IG.</p>}
              <div className="contract-totals">
                <span>{rule.pass.length} passing</span>
                <span>{rule.required.length} required</span>
                {missing > 0 && (
                  <strong>
                    {missing.toLocaleString()} missing required fields in source
                  </strong>
                )}
              </div>
              <div className="contract-table" key={group.type}>
                <table>
                  <thead>
                    <tr>
                      <th>Field path</th>
                      <th>Present</th>
                      <th>Pass</th>
                      <th>Required</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paths.map((path) => {
                      const count = fields.get(path) ?? 0;
                      const pct = (count / group.total) * 100;
                      return (
                        <tr key={path}>
                          <td>
                            <code>{path}</code>{" "}
                            {profile?.required.includes(path) && (
                              <small title="Minimum cardinality in the previewed profile">
                                IG min
                              </small>
                            )}{" "}
                            {fixed(group.type, path) ? (
                              <LockKeyhole size={12} />
                            ) : (
                              !rule.known.includes(path) &&
                              fields.has(path) && <small>New</small>
                            )}
                          </td>
                          <td title={count.toLocaleString() + " filled"}>
                            <span className="contract-meter">
                              <i style={{ width: pct + "%" }} />
                            </span>
                            {Math.floor(pct * 10) / 10}%
                          </td>
                          {(["pass", "required"] as const).map((field) => (
                            <td key={field}>
                              <input
                                type="checkbox"
                                aria-label={field + " " + path}
                                checked={rule[field].includes(path)}
                                disabled={
                                  disabled ||
                                  (field === "pass" && fixed(group.type, path))
                                }
                                onChange={(e) =>
                                  update(
                                    changeRule(
                                      rule,
                                      path,
                                      field,
                                      e.target.checked
                                    )
                                  )
                                }
                              />
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!paths.length && <p>No matching paths.</p>}
              </div>
            </>
          )}
        </section>
      </div>
      <div className="contract-line">
        <span>
          {config
            ? "New fields are excluded and reported. Required fields must be filled in every record."
            : "All fields pass until you choose a preset or change a field."}
        </span>
      </div>
    </section>
  );
}
