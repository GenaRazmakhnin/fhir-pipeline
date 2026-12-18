import { useRef } from "react";
import { FolderOpen } from "lucide-react";
import type { Runtime } from "./runtime";
export function DirectoryPicker({
  rt,
  source,
}: {
  rt: Runtime;
  source: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  if (rt.nodes.some((n) => n.data.sourcePath)) return null;
  function change(files: File[]) {
    rt.patch(source, { input: undefined, name: undefined });
    rt.scan.choose(files);
  }
  return (
    <div className="qa-source">
      <div className="line">
        <b>{rt.scan.folder || "Server directory"}</b>
        {rt.scan.folder && (
          <button disabled={!!rt.busy} onClick={() => change([])}>
            Use server
          </button>
        )}
      </div>
      <input
        ref={picker}
        aria-label="Local directory"
        type="file"
        hidden
        multiple
        {...{ webkitdirectory: "" }}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          if (files.length) change(files);
          e.currentTarget.value = "";
        }}
      />
      <button
        className="minor"
        disabled={!!rt.busy}
        onClick={() => picker.current?.click()}
      >
        <FolderOpen />
        Choose local folder
      </button>
      <small>
        JSON, JSONL, NDJSON, CSV and TSV · Local files stay in this browser
        during analysis.
      </small>
    </div>
  );
}
