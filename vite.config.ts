import { existsSync, readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import defaults from "./config/defaults.json" with { type: "json" };

// The UI is served by Vite and talks to the API server. Proxying /api keeps
// the browser on one origin, so there is no CORS setup. Ports come from the
// same places as the server's: config/defaults.json, config/local.json, .env.
const local = existsSync("config/local.json") ? (JSON.parse(readFileSync("config/local.json", "utf8")) as Partial<typeof defaults>) : {};
const env = loadEnv("development", process.cwd(), "");
const apiPort = env.API_PORT ?? local.server?.apiPort ?? defaults.server.apiPort;
const uiPort = Number(env.UI_PORT ?? local.server?.uiPort ?? defaults.server.uiPort);

export default defineConfig({
  root: "web",
  plugins: [react()],
  server: {
    port: uiPort,
    proxy: {
      "/api": { target: `http://localhost:${apiPort}`, changeOrigin: true },
    },
  },
});
