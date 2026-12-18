import { localReader } from "./localSources";
import { useRef, useEffect, useState } from "react";
import { assess, type Assessment, type FileReport } from "./assessment";
import { request } from "./inventory";
export function useAssessment(reader?: ReturnType<typeof localReader>) {
  const [state, set] = useState<{
    id: string;
    running: boolean;
    done: number;
    total: number;
    file: string;
    files: FileReport[];
    report?: Assessment;
    error?: string;
  }>();
  const [local, setLocal] = useState<{
    name: string;
    get: ReturnType<typeof localReader>;
  }>();
  const get = local?.get ?? reader ?? request;
  function choose(files: File[]) {
    reset();
    setLocal(
      files.length
        ? {
            name: files[0].webkitRelativePath.split("/")[0] || "Local folder",
            get: localReader(files),
          }
        : undefined
    );
  }
  const controller = useRef<AbortController | null>(null);
  function reset() {
    controller.current?.abort();
    set(undefined);
  }
  useEffect(() => () => controller.current?.abort(), []);
  async function start(id: string) {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    set({
      id,
      running: true,
      done: 0,
      total: 0,
      file: "Reading directory…",
      files: [],
    });
    try {
      const report = await assess(
        get,
        (done, total, file, files) => {
          if (!c.signal.aborted)
            set({ id, running: true, done, total, file, files: [...files] });
        },
        c.signal, false
      );
      if (!c.signal.aborted)
        set({
          id,
          report,
          running: false,
          done: report.files.length,
          total: report.files.length,
          file: "",
          files: report.files,
        });
    } catch (e) {
      if (!c.signal.aborted)
        set(
          (old) =>
            old && {
              ...old,
              running: false,
              error: e instanceof Error ? e.message : "Analysis failed",
            }
        );
    }
  }
  function loadReport(id: string, report: Assessment) {
    controller.current?.abort();
    set({
      id,
      report,
      running: false,
      done: report.files.length,
      total: report.files.length,
      file: "",
      files: report.files,
    });
  }
  return { state, start, reset, get, choose, loadReport, folder: local?.name };
}
