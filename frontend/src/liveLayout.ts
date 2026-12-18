import { Position } from "@xyflow/react";
import type { Pipeline } from "./blocks";

// Reflow simple runs for the available width. Keep authored positions on branched graphs.
export function liveLayout(graph: Pipeline, narrow: boolean) {
  const { nodes, edges } = graph;
  if (
    edges.length !== nodes.length - 1 ||
    nodes
      .slice(1)
      .some(
        (n, i) =>
          !edges.some(
            (e) =>
              e.source === nodes[i].id && e.target === n.id && !e.targetHandle
          )
      )
  )
    return;
  const columns = narrow ? 2 : 3;
  return nodes.map((_, i) => {
    const row = Math.floor(i / columns),
      col = i % columns;
    const forward = row % 2 === 0;
    return {
      position: {
        x: (forward ? col : columns - 1 - col) * (narrow ? 220 : 254),
        y: row * (narrow ? 144 : 184),
      },
      entry:
        col === 0 ? Position.Top : forward ? Position.Left : Position.Right,
      exit:
        col === columns - 1
          ? Position.Bottom
          : forward
          ? Position.Right
          : Position.Left,
    };
  });
}
