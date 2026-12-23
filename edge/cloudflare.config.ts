import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "aintonly-edge",
    compatibilityDate: "2026-12-23",
    // Written by `artery build`: the JS shim plus build/app.wasm.
    entrypoint: "./build/worker.js",
    env: {
      API_BASE: bindings.text("https://api.aintonlyai.world"),
    },
  },
});
