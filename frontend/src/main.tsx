import {
  createBrowserRouter,
  RouterProvider,
  useOutletContext,
} from "react-router";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";

import { Projects } from "./Projects";
import { Connections } from "./Connections";
import { McpSetup } from "./McpSetup";

// The layout keeps the editable canvas mounted across project routes.
function CanvasRoute() {
  return null;
}
function ActivityRoute() {
  return useOutletContext<ReactNode>();
}

const router = createBrowserRouter([
  {
    Component: App,
    children: [
      { index: true, Component: Projects },
      { path: "editor", Component: CanvasRoute },
      { path: "settings", Component: Connections },
      { path: "settings/mcp", Component: McpSetup },
      {
        path: "projects/:project",
        children: [
          { index: true, Component: Projects },
          ...["files", "runs", "versions"].map((path) => ({
            path,
            Component: Projects,
          })),
          { path: "pipeline", Component: CanvasRoute },
          { path: "pipeline/activity", Component: ActivityRoute },
        ],
      },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>
);
