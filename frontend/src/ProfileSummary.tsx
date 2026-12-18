import { useRef, useState } from "react";
import type { Policy, ProfileResult } from "./profileTypes";
import { resolveDependencies } from "./packageSet";
import { ProfileReport } from "./ProfileReport";
import type { Runtime } from "./runtime";
import { request } from "./inventory";

export function DependencyPicker({
  policy,
  save,
}: {
  policy: Policy;
  save: (p: Policy) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [message, set] = useState("");
  const [loading, wait] = useState(false);
  return (
    <div>
      <input
        type="file"
        hidden
        multiple
        {...{ webkitdirectory: "" }}
        ref={picker}
        aria-label="Local IG dependency folder"
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (!files.length) return;
          wait(true);
          try {
            const result = await resolveDependencies(policy.packages, files);
            const count = result.packages.length - policy.packages.length;
            if (count) save({ ...policy, packages: result.packages });
            set(
              count +
                " added · " +
                result.missing.length +
                " unresolved. " +
                result.missing.join(", "),
            );
          } catch {
            set("Check the folder and archive limits.");
          } finally {
            wait(false);
          }
        }}
      />
      <button
        className="minor"
        disabled={loading}
        onClick={() => picker.current?.click()}
      >
        {loading ? "Resolving…" : "Find dependencies in local folder"}
      </button>
      {message && <p>{message}</p>}
    </div>
  );
}

export function ProfileSummary({
  result,
  before,
  rt,
  source,
}: {
  result: ProfileResult;
  before?: ProfileResult;
  rt: Runtime;
  source?: string;
}) {
  const [message, set] = useState("");
  const name = source ? rt.records[source]?.name : undefined;
  return (
    <>
      <div className="pr-kpis inline-profile">
        {(
          [
            ["R4 failed", result.baseFailed],
            ["IG failed", result.profileFailed],
            ["Conflicts", result.conflicts],
            ["Unmatched", result.unmatched],
          ] as const
        ).map(([key, value]) => (
          <div key={key}>
            {key}
            <strong className={value ? "q1" : "q4"}>{value}</strong>
          </div>
        ))}
      </div>
      <ProfileReport result={result} before={before} />
      {result.issues.slice(0, 5).map((issue, i) => (
        <details className={"profile-hint " + issue.severity} key={i}>
          <summary>
            {issue.path} · {issue.message} × {issue.count}
          </summary>
          <p>{issue.hint}</p>
          <small>
            {issue.profiles.map((s) => s.split("/").pop()).join(" · ")}
          </small>
        </details>
      ))}
      {name &&
        source &&
        !rt.frozen &&
        !rt.scan.folder &&
        rt.nodes.find((n) => n.id === source)?.data.kind === "directory" && (
          <>
            <button
              className="minor"
              disabled={!!rt.busy}
              onClick={async () => {
                try {
                  const proposal = await request("agent");
                  if (proposal?.file === name) rt.mapFile(source, name);
                  else
                    set(
                      "No matching draft. Use propose_mapping in the external MCP session for " +
                        name +
                        ".",
                    );
                } catch {
                  set("Agent monitor unavailable.");
                }
              }}
            >
              Check for MCP repair
            </button>
            {message && <p>{message}</p>}
          </>
        )}
    </>
  );
}
