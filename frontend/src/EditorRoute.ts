import { createContext, useContext } from "react";

// The open graph keeps its own file and snapshot while another tab is visible.
export const EditorRoute = createContext(new URLSearchParams());
export const useEditorQuery = () => useContext(EditorRoute);
