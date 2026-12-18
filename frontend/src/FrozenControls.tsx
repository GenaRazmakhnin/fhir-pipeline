import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import type { Runtime } from "./runtime";
import type { Pipeline } from "./blocks";
import { serializeFrozen, readFrozen } from "./frozen";
export function FrozenControls({
  rt,
  graph,
}: {
  rt: Runtime;
  graph: Pipeline;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button
        title={
          rt.frozen
            ? "Save frozen settings, rules, FML and IGs. Excludes source documents."
            : "Restore trusted frozen settings for this layout"
        }
        disabled={busy || !!rt.busy}
        onClick={() => {
          if (!rt.frozen) {
            input.current?.click();
            return;
          }
          try {
            const a = document.createElement("a");
            a.download = "pipeline.frozen.json";
            a.href = URL.createObjectURL(
              new Blob([serializeFrozen(graph, rt.records)], {
                type: "application/json",
              }),
            );
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 30000);
          } catch {
            alert("Cannot export this workflow. Check configuration limits.");
          }
        }}
      >
        {rt.frozen ? (
          <>
            <Download />
            Save frozen
          </>
        ) : (
          <>
            <Upload />
            Load frozen
          </>
        )}
      </button>
      <input
        type="file"
        ref={input}
        hidden
        aria-label="Frozen settings"
        accept=".json"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file || rt.frozen || rt.busy) return;
          if (file.size > 128 * 1024 * 1024) {
            alert("Maximum snapshot size is 128 MiB.");
            return;
          }
          if (
            !confirm(
              "Replace current settings with this trusted frozen workflow? Choose the source again before running.",
            )
          )
            return;
          setBusy(true);
          try {
            const records = await readFrozen(graph, await file.text());
            rt.restore(records);
          } catch {
            alert(
              "Invalid snapshot or different layout. Check your packages and graph.",
            );
          } finally {
            setBusy(false);
          }
        }}
      />
    </>
  );
}
