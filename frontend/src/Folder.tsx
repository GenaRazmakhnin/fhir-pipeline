import { DirectoryChecks } from "./Diagnostics";
import type { Group } from "./completeness";
import { CoverageButton } from "./Heatmap";
import { useEffect, useState } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import type { Runtime } from "./runtime";
import { request } from "./inventory";
type Summary = {
  directory: string;
  skipped: number;
  files: {
    path: string;
    size: number;
    resourceTypes: Record<string, number>;
    entries: number;
    records: number;
    fields: string[];
    error?: string;
    fieldsTruncated?: boolean;
  }[];
};
export function Folder({
  rt,
  source,
  id,
}: {
  rt: Runtime;
  source: string;
  id: string;
}) {
  const [summary, set] = useState<Summary>(),
    [error, warn] = useState(""),
    [revision, reload] = useState(0);
  const [rates, coverage] = useState<Group[]>([]);
  const current = rt.records[source]?.name;
  useEffect(() => {
    let stale = false;
    set(undefined);
    warn("");
    coverage([]);
    request("sources/completeness")
      .then((report) => {
        if (!stale) coverage(report.groups);
      })
      .catch(() => {
        if (!stale) warn("Completeness unavailable.");
      });
    request("sources/summary")
      .then((s) => {
        if (!stale) set(s);
      })
      .catch((e) => {
        if (!stale) warn(String(e));
      });
    return () => {
      stale = true;
    };
  }, [revision]);
  if (!summary) return <p>{error || "Inspecting directory…"}</p>;
  async function choose(path: string) {
    try {
      const input = await request(
        "sources/file?path=" + encodeURIComponent(path),
      );
      rt.patch(source, { input, name: path, status: path });
      warn("");
    } catch (e) {
      warn(String(e));
    }
  }
  const totals = new Map<string, number>();
  let entries = 0,
    plain = 0;
  const paths = new Set<string>();
  for (const f of summary.files) {
    if (f.error) continue;
    entries += f.entries;
    if (!Object.keys(f.resourceTypes).length) plain++;
    for (const [type, n] of Object.entries(f.resourceTypes))
      totals.set(type, (totals.get(type) || 0) + n);
    f.fields.forEach((p) => paths.add(p));
  }
  const body = {
    fields: Array.from(paths)
      .slice(0, 100)
      .map((p) => p.slice(0, 100)),
    resources: [
      summary.files.length + " files",
      plain + " non-FHIR JSON files",
      entries + " Bundle entries",
      ...rates
        .flatMap((g) =>
          g.fields
            .filter((f) => f.present > 0 && f.present < g.total)
            .map(
              (f) =>
                g.type +
                "." +
                f.path.slice(0, 60) +
                " missing " +
                (g.total - f.present) +
                "/" +
                g.total,
            ),
        )
        .slice(0, 55),
      ...Array.from(totals, ([k, n]) => k.slice(0, 60) + " × " + n).slice(
        0,
        50,
      ),
    ],
    issues: summary.skipped ? [summary.skipped + " skipped"] : [],
  };
  const review = rt.records[id]?.review;
  const busy = review?.pending;
  return (
    <>
      <div className="line">
        Directory · {summary.directory}
        <button title="Refresh summary" onClick={() => reload(revision + 1)}>
          <RefreshCw />
        </button>
      </div>
      <CoverageButton label="Directory completeness" />
      <div className="stats">
        <div>
          <strong>{summary.files.length}</strong>Files
        </div>
        <div>
          <strong>{totals.get("Bundle") || 0}</strong>Bundles
        </div>
        <div>
          <strong>{entries}</strong>Entries
        </div>
      </div>
      <DirectoryChecks files={summary.files} choose={choose} />
      {Array.from(totals, ([k, n]) => (
        <div key={k} className="line">
          {k}
          <b>{n}</b>
        </div>
      ))}
      <div className="line">
        Other JSON files<b>{plain}</b>
      </div>
      {!!summary.skipped && (
        <div className="bad">{summary.skipped} skipped</div>
      )}
      {rates
        .filter((g) => g.type === "Patient")
        .map((g) => (
          <div key={g.type} className="coverage-mini">
            <h3>Patient · directory coverage</h3>
            {g.fields
              .filter((f) =>
                [
                  "birthDate",
                  "identifier",
                  "gender",
                  "name",
                  "telecom",
                ].includes(f.path),
              )
              .map((f) => (
                <div className="line" key={f.path}>
                  {f.path}
                  <meter min="0" max={g.total} value={f.present} />
                  <b>{Number(((100 * f.present) / g.total).toFixed(2))}%</b>
                </div>
              ))}
          </div>
        ))}
      <div className="agentbox">
        <details>
          <summary>Metadata sent to Codex</summary>
          <pre>{JSON.stringify(body, null, 2)}</pre>
        </details>
        <button
          className="minor"
          disabled={busy || rt.frozen}
          onClick={() => rt.review(id, body)}
        >
          <Sparkles />
          {busy ? "Reviewing…" : "Summarize directory"}
        </button>
        {review?.key === JSON.stringify(body) && (
          <p className="answer">{review?.answer}</p>
        )}
      </div>
      <h3>Choose one file for mapping</h3>
      {error && <p className="bad">{error}</p>}
      {summary.files.map((f) => (
        <details key={f.path}>
          <summary>
            {f.path} {current === f.path ? " · Selected" : ""}
          </summary>
          {f.error ? (
            <p>{f.error}</p>
          ) : (
            <>
              <p>
                {f.records} top-level · {f.entries} entries
              </p>
              {!!Object.keys(f.resourceTypes).length && (
                <CoverageButton file={f.path} label="View file completeness" />
              )}
              <button className="minor" onClick={() => choose(f.path)}>
                Select file
              </button>
              {!rt.frozen && (
                <button
                  className="minor"
                  disabled={!!rt.busy}
                  title="Send structure and diagnostics to Codex to draft new FML"
                  onClick={() => rt.mapFile(source, f.path)}
                >
                  <Sparkles />
                  Map with Codex
                </button>
              )}
              <pre>
                {f.fields.join("\n")}
                {f.fieldsTruncated ? "\n…" : ""}
              </pre>
            </>
          )}
        </details>
      ))}
    </>
  );
}
