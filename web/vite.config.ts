import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const server = process.env.DOCTARR_SERVER ?? "http://localhost:3628"

export default defineConfig({
  // Relative asset paths, so the same build works under any URL base.
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    proxy: {
      "/api": server,
      "/initialize.json": server,
      "/ping": server,
      "/ws": { target: server, ws: true },
    },
  },
})
