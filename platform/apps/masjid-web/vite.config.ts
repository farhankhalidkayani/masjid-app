import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev: the browser talks to the API through this proxy, so requests are same-origin (no CORS, no token in URLs).
// ponytail: production assumes the same arrangement (reverse proxy); add a CORS allowlist if hosted separately.
const API = process.env.API_URL ?? "http://localhost:3000";
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/v1": API, "/widget.js": API, "/display": API, "/display.js": API, "/healthz": API } },
  build: { sourcemap: true },
});
