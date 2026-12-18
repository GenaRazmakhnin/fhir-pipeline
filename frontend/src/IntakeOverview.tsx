import { useState } from "react";
import { Link } from "./navigation";
import { ChevronRight, Folder } from "lucide-react";
import type { intake } from "./intake";
import "./intake.css";
const fmt = (n: number) => n.toLocaleString("en-US");
export function IntakeOverview({
  data, version,
  filesURL,
  inspect,
  coverage,
}: {
  version: string;
  data: ReturnType<typeof intake>;
  filesURL: string;
  inspect: (path: string) => void;
  coverage: (type: string) => void;
}) {
  const { folders, kinds, tasks, types, checked, affected, other } = data;
  const [all, expand] = useState(false);
  const [allFolders, expandFolders] = useState(false);
  const count = folders.reduce((s, f) => s + f.count, 0);
  if (!count) return <p>No supported files in this folder.</p>;
  return (
    <div className="intake">
      <div className="intake-summary">
        <div>
          <strong>
            {fmt(count)} {count === 1 ? "file" : "files"}
          </strong>
          <span>
            {tasks.length ? fmt(tasks.length) + " to review" : "No findings"}
          </span>
          <span>{checked ? "Base " + version + " · No IG profiles" : "Source · Structure only"}</span>
        </div>
        <div className="intake-bar" aria-hidden>
          {kinds.map(([kind, n]) => (
            <span key={kind} data-kind={kind} style={{ flex: n }} />
          ))}
        </div>
        <div className="intake-key">
          {kinds.map(([kind, n]) => (
            <span key={kind}>
              <span data-kind={kind} />
              {kind} <b>{fmt(n)}</b>
            </span>
          ))}
        </div>
      </div>
      <div className="intake-columns">
        <section className="ps-box">
          <div className="intake-heading">
            <strong>Source folders</strong>
            <Link to={filesURL}>All files →</Link>
          </div>
          {(allFolders ? folders : folders.slice(0, 6)).map((f) => (
            <Link
              className="intake-row"
              key={f.name}
              to={filesURL + "&folder=" + encodeURIComponent(f.name)}
            >
              <Folder />
              <div>
                <b>{f.name || "Root files"}</b>
                <small>{[...f.formats].join(" · ")}</small>
              </div>
              <span>
                {f.count} {f.count === 1 ? "file" : "files"}
              </span>
              <span
                className="intake-status"
                data-tone={f.review ? "review" : "clean"}
              >
                {f.review ? f.review + " to review" : "Scanned"}
              </span>
              <ChevronRight />
            </Link>
          ))}
          {folders.length > 6 && (
            <button
              className="intake-more"
              onClick={() => expandFolders(!allFolders)}
            >
              {allFolders
                ? "Show first six"
                : "Show all " + folders.length + " folders"}
            </button>
          )}
        </section>
        <section className="ps-box">
          <div className="intake-heading">
            <strong>Review first</strong>
            <span>
              {fmt(tasks.length)} {tasks.length === 1 ? "file" : "files"}
            </span>
          </div>
          {(all ? tasks : tasks.slice(0, 5)).map((t) => (
            <button
              className="intake-row"
              key={t.path}
              title={t.path}
              onClick={() => inspect(t.path)}
            >
              <span
                className="intake-status"
                data-tone={t.rank < 2 ? "error" : "review"}
              >
                {t.label}
              </span>
              <div>
                <b>{t.name}</b>
                <small>{t.message}</small>
              </div>
              {!!t.count && t.rank !== 2 && t.rank !== 3 && (
                <span>
                  {fmt(t.count)}{" "}
                  {t.rank === 1
                    ? t.count === 1
                      ? "error"
                      : "errors"
                    : t.count === 1
                    ? "warning"
                    : "warnings"}
                </span>
              )}
              <ChevronRight />
            </button>
          ))}
          {!tasks.length && (
            <p>No errors, warnings or duplicate files detected.</p>
          )}
          {tasks.length > 5 && (
            <button className="intake-more" onClick={() => expand(!all)}>
              {all
                ? "Show first five"
                : "Show all " + fmt(tasks.length) + " files"}
            </button>
          )}
        </section>
      </div>
      {(types.length > 0 || other > 0) && (
        <section className="intake-bottom ps-box">
          <div className="intake-heading">
            <strong>Field completeness</strong>
            <span>
              {checked > 0 &&
                fmt(checked) + " " + version + " checked · " + fmt(affected) + " failed"}
              {checked > 0 && other > 0 && " · "}
              {other > 0 && fmt(other) + " non-FHIR rows"}
            </span>
          </div>
          <div>
            {types.map(([type, n]) => (
              <button key={type} onClick={() => coverage(type)}>
                {type} <b>{fmt(n)}</b>
              </button>
            ))}
            {!!other && (
              <Link to={filesURL + "&nonFHIR"}>Non-FHIR files →</Link>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
