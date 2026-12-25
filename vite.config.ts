import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiPort = process.env.TIMETIME_PORT || "30144";

export default defineConfig({
  // Public sub-path when served behind a reverse proxy (e.g. /timetime).
  base: process.env.TIMETIME_BASE_PATH || "/",
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
});
