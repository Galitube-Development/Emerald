import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// Tauri sets TAURI_DEV_HOST when `tauri android dev` runs on a phone, so the phone can
// reach the dev server over the network.
const host = process.env.TAURI_DEV_HOST;

// What Cloudflare Pages sends with the web app: only its own code runs, it talks to nothing
// but encrypted servers, no other page can frame it, and no server learns where a link was.
// Pictures only from its own code: one named in a note would tell this site the name.
// Styles are inline because CodeMirror adds its own.
const HEADERS = `/*
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src data:; connect-src 'self' https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(), geolocation=(), microphone=()
  Referrer-Policy: no-referrer
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
`;
const headers = (): Plugin => ({
  name: "emerald-web-headers",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "_headers", source: HEADERS });
  },
  transformIndexHtml: (html) => html.replace("/emerald.png", `data:image/png;base64,${readFileSync(new URL("../assets/emerald-32.png", import.meta.url), "base64")}`),
});

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "web" ? [headers()] : [])],
  clearScreen: false,
  // `npm run build:web`, the web app: a server answers instead of the Rust side.
  resolve: mode === "web" ? { alias: [{ find: /^@tauri-apps\/(?!api\/mocks$).*/, replacement: fileURLToPath(new URL("src/web/native.ts", import.meta.url)) }] } : undefined,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    // The fonts are shared with the desktop client in ../assets.
    fs: { allow: [".."] },
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: { target: "es2021", sourcemap: false, outDir: mode === "web" ? "dist-web" : "dist", assetsInlineLimit: mode === "web" ? (file) => (file.endsWith(".png") ? true : undefined) : undefined },
}));
