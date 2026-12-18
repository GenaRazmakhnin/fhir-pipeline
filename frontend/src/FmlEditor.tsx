import { autocompletion } from "@codemirror/autocomplete";
import { sourcePosition, type Substitution } from "./conditions";
import { expandFml } from "./conditions.ts";
import type { Policy } from "./profileTypes";
import { fhirContext } from "./engine";
import { useEffect, useRef, useState } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  bracketMatching,
  defaultHighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { EditorView, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { Download } from "lucide-react";
import type { Fhir } from "@octofhir/wasm-r4";
import "./FmlEditor.css";

import { Transaction } from "@codemirror/state";
import { tags } from "@lezer/highlight";
const fml = StreamLanguage.define({
  tokenTable: { fmlFunction: tags.function(tags.variableName) },
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match(/^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/))
      return "string";
    if (
      stream.match(
        /^(map|uses|imports|as|alias|source|target|group|then|where|check|log|extends|conceptmap|prefix|default|let)\b/
      )
    )
      return "keyword";
    if (stream.match(/^\w+(?=\()/)) return "fmlFunction";
    if (stream.match(/^[A-Z]\w*/)) return "typeName";
    if (stream.match(/^\d+(\.\d+)?/)) return "number";
    if (stream.match(/^(->|=|:)/)) return "operator";
    if (!stream.match(/^\w+/)) stream.next();
    return null;
  },
});

type Finding = {
  start: number;
  end: number;
  severity: Diagnostic["severity"];
  message: string;
};

function check(runtime: Fhir, text: string): Diagnostic[] {
  const findings: Finding[] = runtime.fmlCheck(text);
  // FML gives UTF-8 byte positions. CodeMirror counts UTF-16 code units.
  if (!findings.length) return [];
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  const offset = (n: number) => decoder.decode(bytes.subarray(0, n)).length;
  return findings.map(({ start, end, severity, message }) => ({
    from: offset(start),
    to: offset(end),
    severity,
    message,
  }));
}

type Props = {
  value: string;
  onChange: (text: string) => void;
  ig?: Uint8Array;
  policy?: Policy;
};

export default function FmlEditor({ value, onChange, ig, policy }: Props) {
  const context = useRef<{ runtime?: Fhir; policy?: Policy }>({});
  let compiled: string | undefined;
  let expansionError = "";
  try {
    compiled = expandFml(value, policy);
  } catch (e) {
    expansionError = e instanceof Error ? e.message : "Unknown condition";
  }
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const update = useRef(onChange);
  const [status, setStatus] = useState("");
  const [issues, setIssues] = useState<Diagnostic[]>([]);
  const [runtime, setRuntime] = useState<Fhir>();
  const [error, setError] = useState("");
  context.current = { runtime, policy };
  useEffect(() => {
    update.current = onChange;
  }, [onChange]);

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      extensions: [
        fml,
        syntaxHighlighting(defaultHighlightStyle),
        autocompletion({
          override: [
            (ctx) => {
              const { runtime, policy } = context.current;
              const word = ctx.matchBefore(/\w*/);
              const from = word?.from ?? ctx.pos;
              if (
                !runtime ||
                (!ctx.explicit && ctx.state.sliceDoc(from - 1, from) !== ".")
              )
                return null;
              const uri = "file:///map.fml";
              const server = runtime.fmlLanguageServer();
              try {
                const original = ctx.state.doc.toString();
                const text = expandFml(original, policy);
                const prefix = expandFml(original.slice(0, from), policy).split(
                  "\n"
                );
                server.handle({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "initialize",
                  params: { capabilities: {} },
                });
                server.handle({
                  jsonrpc: "2.0",
                  method: "textDocument/didOpen",
                  params: {
                    textDocument: { uri, version: 1, languageId: "fml", text },
                  },
                });
                const [reply] = server.handle({
                  jsonrpc: "2.0",
                  id: 2,
                  method: "textDocument/completion",
                  params: {
                    textDocument: { uri },
                    position: {
                      line: prefix.length - 1,
                      character: prefix.at(-1)!.length,
                    },
                  },
                });
                return {
                  from,
                  options: (reply?.result?.items ?? []).map(
                    (c: { label: string; detail?: string }) => ({
                      label: c.label,
                      detail: c.detail,
                    })
                  ),
                };
              } catch {
                return null;
              } finally {
                server.free();
              }
            },
          ],
        }),
        lineNumbers(),
        lintGutter(),
        bracketMatching(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.contentAttributes.of({
          "aria-label": "FML",
          spellcheck: "false",
        }),
        placeholder("Paste FML or suggest a map."),
        EditorView.updateListener.of((event) => {
          if (
            event.docChanged &&
            !event.transactions.some((t) => t.isUserEvent("external"))
          )
            update.current(event.state.doc.toString());
        }),
      ],
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, []);

  useEffect(() => {
    let active = true;
    let ctx: Fhir | undefined;
    setError("");
    setRuntime(undefined);
    fhirContext(ig, policy)
      .then((c) => {
        if (!active) {
          c.free();
          return;
        }
        ctx = c;
        setRuntime(c);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
      ctx?.free();
    };
  }, [ig, policy]);

  useEffect(() => {
    const view = editor.current!;
    const text = value.replace(/\r\n?/g, "\n");
    if (view.state.doc.toString() !== text)
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        annotations: [
          Transaction.userEvent.of("external"),
          Transaction.addToHistory.of(false),
        ],
      });
    setIssues([]);
    view.dispatch(setDiagnostics(view.state, []));
    setStatus(text ? "Checking…" : "Empty map");
    if (!text || !runtime) return;
    const timer = setTimeout(() => {
      try {
        if (view.state.doc.toString() !== text) return;
        if (compiled === undefined) return;
        const changes: Substitution[] = [];
        const expanded = expandFml(text, policy, changes);
        const found = check(runtime, expanded).map((d) => ({
          ...d,
          from: sourcePosition(changes, d.from),
          to: sourcePosition(changes, d.to, true),
        }));
        view.dispatch(setDiagnostics(view.state, found));
        setIssues(found);
        setStatus(
          found.length
            ? found.length + " issue" + (found.length === 1 ? "" : "s")
            : "FML verified · Ctrl+Space"
        );
      } catch (e) {
        setStatus(String(e));
      }
    }, 280);
    return () => clearTimeout(timer);
  }, [runtime, value, compiled]);

  return (
    <div className="fml-editor">
      {!!policy?.conditions?.length && (
        <div className="fml-conditions">
          <strong>Insert FHIRPath guard</strong>
          {policy.conditions.map((c) => (
            <button
              type="button"
              key={c.name}
              title={c.expression}
              onClick={() => {
                const view = editor.current!;
                view.dispatch(
                  view.state.replaceSelection(
                    "where (@condition(" + c.name + "))"
                  )
                );
                view.focus();
              }}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
      <div ref={host} />
      {compiled !== undefined && compiled !== value && (
        <details className="fml-expanded">
          <summary>Expanded FML · used on run and freeze</summary>
          <pre>{compiled}</pre>
        </details>
      )}
      <div className="fml-footer">
        <span role="status">{expansionError || error || status}</span>
        {compiled !== undefined && (
          <a
            download="mapping.fml"
            href={
              "data:text/plain;charset=utf-8," + encodeURIComponent(compiled)
            }
          >
            <Download size={14} />
            Download .fml
          </a>
        )}
      </div>
      {issues.length > 0 && (
        <div className="fml-issues">
          {issues.map((d, i) => (
            <button
              type="button"
              key={i}
              onClick={() => {
                const view = editor.current!;
                view.dispatch({
                  selection: { anchor: d.from, head: d.to },
                  scrollIntoView: true,
                });
                view.focus();
              }}
            >
              {d.severity} · {d.message}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
