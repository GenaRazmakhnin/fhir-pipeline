import { useLayoutEffect, useRef } from "react";

export function PanelResize({
  panel,
}: {
  panel: "library" | "inspector" | "activity";
}) {
  const handle = useRef<HTMLDivElement>(null);
  const left = panel === "library";
  const key = "studio.width." + panel;
  const min = left ? 190 : panel === "activity" ? 265 : 350;
  const start = useRef({ x: 0, width: 0 });
  function width() {
    const el = handle.current!;
    return (
      (left
        ? el.previousElementSibling
        : el.nextElementSibling
      )?.getBoundingClientRect().width ?? min
    );
  }
  function resize(value?: number) {
    const el = handle.current!;
    const host = el.parentElement!;
    const max = Math.max(
      min,
      Math.min(left ? 420 : 1050, host.clientWidth - 340)
    );
    const prop = "--" + panel + "-width";
    if (value === undefined) host.style.removeProperty(prop);
    else
      host.style.setProperty(prop, Math.min(max, Math.max(min, value)) + "px");
    el.setAttribute("aria-valuemin", String(min));
    el.setAttribute("aria-valuemax", String(max));
    el.setAttribute("aria-valuenow", String(Math.round(width())));
  }
  function persist(reset = false) {
    try {
      if (reset) localStorage.removeItem(key);
      else localStorage.setItem(key, String(width()));
    } catch {
      /* Storage may be disabled. */
    }
  }
  useLayoutEffect(() => {
    const host = handle.current!.parentElement!;
    const sync = () => {
      if (!host.clientWidth) return;
      let value = 0;
      try {
        value = Number(localStorage.getItem(key));
      } catch {}
      resize(value > 0 ? value : undefined);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    return () => observer.disconnect();
  }, [key]);
  return (
    <div
      ref={handle}
      role="separator"
      tabIndex={0}
      aria-label={"Resize " + panel}
      aria-orientation="vertical"
      title="Drag or use arrow keys to resize · Double-click to reset"
      className="panel-resize"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, width: width() };
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          resize(
            start.current.width +
              (e.clientX - start.current.x) * (left ? 1 : -1)
          );
      }}
      onLostPointerCapture={() => persist()}
      onDoubleClick={() => {
        resize();
        persist(true);
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        resize(width() + ((e.key === "ArrowRight") === left ? 24 : -24));
        persist();
      }}
    />
  );
}
