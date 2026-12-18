import { useEffect, useMemo, useRef, useState } from "react";
import { LockKeyhole, SlidersHorizontal, X } from "lucide-react";
import { completeness, type Group } from "./completeness";
import {
  changeRule,
  fixed,
  makeRule,
  type Rule,
  type ContractConfig,
  type ContractReport,
  type Preset,
} from "./contract";
import "./contract.css";

type Props = {
  input: unknown;
  config?: ContractConfig;
  onChange: (c: ContractConfig) => void;
  report?: ContractReport;
  profiles?: string[];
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
      (r) => r.resourceType === "StructureDefinition" && r.kind === "resource",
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
              !e.path.includes("["),
          )
          .map((e) => e.path.slice(r.type.length + 1)),
      );
      const required = [...paths].filter((p) =>
        p
          .split(".")
          .every((_, i, parts) => paths.has(parts.slice(0, i + 1).join("."))),
      );
      return { name: r.name, type: r.type, url: r.url, required };
    })
    .filter((r) => r.required.length);
}

function Editor({
  groups,
  config,
  ig,
  profiles,
  onChange,
  close,
}: Omit<Props, "input"> & { groups: Group[]; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(() =>
    groups.map(
      (g) =>
        config?.rules.find((r) => r.type === g.type) ?? {
          ...makeRule(g),
          enabled: !config || g.type === "Bundle",
        },
    ),
  );
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      groups.findIndex((g) => g.type !== "Bundle"),
    ),
  );
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Profile[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!ig) return;
    let live = true;
    readProfiles(ig).then(
      (items) => {
        if (live) setOptions(items);
      },
      () => {
        if (live) setError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [ig]);
  const group = groups[index],
    rule = draft[index];
  const update = (next: Rule) =>
    setDraft(draft.map((r, i) => (i === index ? next : r)));
  const fields = new Map(group.fields.map((f) => [f.path, f.present]));
  const paths = [...new Set([...fields.keys(), ...rule.known, ...rule.pass])]
    .sort()
    .filter((path) => path.toLowerCase().includes(query.trim().toLowerCase()));
  const missing = rule.required.reduce(
    (n, path) => n + group.total - (fields.get(path) ?? 0),
    0,
  );
  const choices = options.filter(
    (p) =>
      p.type === group.type && (!profiles?.length || profiles.includes(p.url)),
  );
  const presets: Preset[] = ["All fields", "100% filled", "Above 90%"];
  function save() {
    const rules = draft.map((r, i) => ({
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
          (r) => !rules.some((d) => r.type === d.type),
        ),
      ],
    });
    close();
  }
  return (
    <dialog
      ref={modal}
      className="contract-modal"
      aria-label="Data contract"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="contract-line">
        <h2>Data contract</h2>
        <button aria-label="Close contract" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="contract-grid">
        <nav>
          {groups.map((g, i) => (
            <button
              key={g.type}
              aria-pressed={index === i}
              onClick={() => {
                setIndex(i);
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
            <p>
              Exclusion works for array items and collection entries. Excluding
              a required container or an embedded resource blocks the run.
            </p>
          ) : (
            <>
              <div className="contract-tools">
                {presets.map((p) => (
                  <button
                    className="minor"
                    key={p}
                    onClick={() => update(makeRule(group, p))}
                  >
                    {p}
                  </button>
                ))}
                {choices.length > 0 && (
                  <select
                    aria-label="IG required fields"
                    value=""
                    onChange={(e) =>
                      update(
                        makeRule(
                          group,
                          "IG required",
                          choices[Number(e.target.value)].required,
                        ),
                      )
                    }
                  >
                    <option disabled value="">
                      IG required
                    </option>
                    {choices.map((p, i) => (
                      <option key={p.url} value={i}>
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
                    query.trim(),
                  ) && (
                    <button
                      className="minor"
                      onClick={() =>
                        update(changeRule(rule, query.trim(), "required", true))
                      }
                    >
                      Require this path
                    </button>
                  )}
              </div>
              {error && <p>Could not read profile rules from the IG.</p>}
              <p>
                Presets replace this type’s selection. Required paths must
                contain a value per record.{" "}
                {choices.length > 0 &&
                  "IG rules cover unconditional minimums only. Validate slices and choices separately."}
              </p>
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
                                  field === "pass" && fixed(group.type, path)
                                }
                                onChange={(e) =>
                                  update(
                                    changeRule(
                                      rule,
                                      path,
                                      field,
                                      e.target.checked,
                                    ),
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
          After locking, unexpected fields are excluded and reported. Resource
          types and Bundle entry metadata are preserved.
        </span>
        <button className="minor" onClick={close}>
          Cancel
        </button>
        <button
          className="primary"
          disabled={!draft.some((r) => r.enabled)}
          onClick={save}
        >
          Lock contract
        </button>
      </div>
    </dialog>
  );
}
export default function ContractEditor(props: Props) {
  const { input, report, config } = props;
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => completeness(input, false), [input]);
  return (
    <div className="contract-panel">
      <h3>
        <SlidersHorizontal size={15} />{" "}
        {config ? "Contract locked" : "All fields pass"}
      </h3>
      <p>
        {groups.length
          ? config
            ? config.rules.filter((r) => r.enabled).length +
              " types enabled · " +
              config.rules
                .filter((r) => r.enabled)
                .reduce((sum, r) => sum + r.required.length, 0) +
              " required paths"
            : "Choose which fields to keep and which must be present. Only aggregate coverage is shown."
          : "Run the source to inspect available fields."}
      </p>
      <button
        className="primary"
        disabled={!groups.length}
        onClick={() => setOpen(true)}
      >
        {config ? "Edit contract" : "Select fields"}
      </button>
      {open && groups.length > 0 && (
        <Editor {...props} groups={groups} close={() => setOpen(false)} />
      )}
      {report && (
        <>
          <h3>Last run</h3>
          <p>
            {report.violations} violations · {report.warnings} warnings ·{" "}
            {report.excluded} exclusions
          </p>
          {report.details.map((d) => (
            <p key={JSON.stringify([d.type, d.path, d.reason])}>
              <code>
                {d.type}.{d.path}
              </code>
              <br />
              {d.reason} × {d.count.toLocaleString()}
            </p>
          ))}
        </>
      )}
    </div>
  );
}
