import { useEffect, useRef, useState } from "react";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { autocompletion, startCompletion } from "@codemirror/autocomplete";
import {
  StreamLanguage,
  syntaxHighlighting,
  defaultHighlightStyle,
  bracketMatching,
} from "@codemirror/language";
import { request } from "./inventory";
const path = StreamLanguage.define({
  token(s) {
    if (s.eatSpace()) return null;
    if (s.match(/^'(?:[^'\\]|\\.)*'/)) return "string";
    if (s.match(/^(and|or|not|as|is|in|contains|implies|true|false|xor)\b/))
      return "keyword";
    if (s.match(/^[%$]\w+/)) return "variableName.special";
    if (s.match(/^\d+/)) return "number";
    if (s.match(/^\w+(?=\()/)) return "variableName.function";
    if (s.match(/^[A-Z]\w*/)) return "typeName";
    if (!s.match(/^\w+/)) s.next();
    return null;
  },
});
export function PathEditor({
  value,
  resource,
  onChange,
  disabled = false,
}: {
  value: string;
  resource: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null),
    editor = useRef<EditorView | null>(null);
  const props = useRef({ value, resource, onChange });
  const [status, note] = useState("");
  props.current = { value, resource, onChange };
  useEffect(() => {
    const view = new EditorView({
      parent: ref.current!,
      doc: props.current.value,
      extensions: [
        path,
        EditorView.lineWrapping,
        EditorView.editable.of(!disabled),
        syntaxHighlighting(defaultHighlightStyle),
        history(),
        bracketMatching(),
        placeholder("subject.exists()"),
        EditorView.contentAttributes.of({
          "aria-label": "FHIRPath expression",
          spellcheck: "false",
        }),
        autocompletion({
          activateOnTyping: false,
          override: [
            async (ctx) => {
              const prefix = ctx.state.sliceDoc(0, ctx.pos);
              const from = ctx.matchBefore(/\w*/)?.from ?? ctx.pos;
              try {
                const list = await request("language/fhirpath", {
                  expression: prefix.slice(0, from),
                  resource: props.current.resource,
                });
                if (ctx.aborted) return null;
                const items = Array.isArray(list) ? list : list?.items ?? [];
                note(items.length ? "" : "No suggestions");
                return {
                  from,
                  options: items.map(
                    (c: { label: string; detail?: string }) => ({
                      label: c.label,
                      detail: c.detail,
                    })
                  ),
                };
              } catch {
                note("Completion unavailable");
                return null;
              }
            },
          ],
        }),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged &&
            !update.transactions.some((t) => t.isUserEvent("external"))
          )
            props.current.onChange(update.state.doc.toString());
        }),
      ],
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [disabled]);
  useEffect(() => {
    const v = editor.current;
    if (v && value !== v.state.doc.toString())
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: value },
        annotations: Transaction.userEvent.of("external"),
      });
  }, [value]);
  return (
    <div className="path-editor">
      <div ref={ref} />
      <button
        type="button"
        disabled={disabled}
        title="Send the expression prefix and resource type to the Studio API for R4 suggestions"
        onClick={() => {
          if (editor.current) {
            editor.current.focus();
            startCompletion(editor.current);
          }
        }}
      >
        R4 suggestions · Ctrl+Space {status}
      </button>
    </div>
  );
}
