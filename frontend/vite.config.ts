import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // The parent workspace contains server-only credentials and SQLite data.
    fs: { allow: [".", "../node_modules"] },
    proxy: {
      "/api": "http://127.0.0.1:3000",
    },
  },
});
