import { useMemo } from "react";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { fmlExcerpt } from "./fmlExcerpt";
import { fml } from "./fmlLanguage";
import type { Decision } from "./audit";

export type LiveDraft = {
  map: string;
  decisions: Decision[];
  step?: number;
  basis?: "pass" | "new" | "same" | "replacement";
};

const basisLabel = {
  pass: "Pass-through → FML",
  new: "New mapping",
  same: "Same as saved FML",
  replacement: "Proposed replacement",
};

function Highlight({ text }: { text: string }) {
  const parts = useMemo(() => {
    const parts = [];
    let offset = 0;
    highlightTree(
      fml.parser.parse(text),
      classHighlighter,
      (from, to, classes) => {
        parts.push(
          text.slice(offset, from),
          <span key={from} className={classes}>
            {text.slice(from, to)}
          </span>
        );
        offset = to;
      }
    );
    parts.push(text.slice(offset));
    return parts;
  }, [text]);
  return <pre>{parts}</pre>;
}

export function LiveMapping({ draft }: { draft: LiveDraft }) {
  const changes = draft.decisions.filter((d) => d.action === "change");
  const kept = draft.decisions.filter((d) => d.action === "keep");
  const text = useMemo(
    () =>
      fmlExcerpt(
        draft.map,
        draft.decisions
          .filter((d) => d.action === "change")
          .map((d) => d.target)
      ),
    [draft]
  );
  return (
    <article className="cast-mapping" aria-label="FML changes">
      <header>
        <strong>FML</strong>
        <span>{draft.basis ? basisLabel[draft.basis] : "Mapping preview"}</span>
      </header>
      {changes.map((d, i) => (
        <div key={i}>
          <b>
            {d.source} → {d.target}
          </b>
          <p>{d.reason}</p>
        </div>
      ))}
      <Highlight text={text} />
      {kept.length > 0 && (
        <small>Unchanged · {kept.map((d) => d.target).join(", ")}</small>
      )}
    </article>
  );
}
