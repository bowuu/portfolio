// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import cloudflare from "@astrojs/cloudflare";
import { execSync } from "node:child_process";
import { patchOcctNoEval } from "./scripts/occtPatch.mjs";

// Automatically extract latest git commit information at build time
let gitCommitDate = "";
let gitCommitHash = process.env.PUBLIC_GIT_COMMIT_HASH || process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA || "";
let gitCommitShortHash = process.env.PUBLIC_GIT_COMMIT_SHORT_HASH || (gitCommitHash ? gitCommitHash.slice(0, 7) : "");

try {
  const out = execSync("git log -1 --format=%H%n%h%n%cI", { encoding: "utf-8" }).trim().split(/\r?\n/);
  if (!gitCommitHash && out[0]) {
    gitCommitHash = out[0];
    gitCommitShortHash = out[1] || out[0].slice(0, 7);
  }
  gitCommitDate = out[2] || new Date().toISOString();
} catch {
  gitCommitDate = new Date().toISOString();
}

process.env.PUBLIC_GIT_COMMIT_DATE = gitCommitDate;
process.env.PUBLIC_GIT_COMMIT_HASH = gitCommitHash;
process.env.PUBLIC_GIT_COMMIT_SHORT_HASH = gitCommitShortHash;

function occtBrowserNodeShims() {
  const STUB_ID = "\0occt-node-shim";
  return {
    name: "occt-browser-node-shims",
    enforce: /** @type {const} */ ("pre"),
    /**
     * @param {string} source
     * @param {string | undefined} importer
     * @param {{ ssr?: boolean } | undefined} options
     */
    resolveId(source, importer, options) {
      if (
        !options?.ssr &&
        importer &&
        importer.includes("occt-import-js") &&
        (source === "fs" || source === "path" || source === "crypto")
      ) {
        return STUB_ID;
      }
      return null;
    },
    /** @param {string} id */
    load(id) {
      if (id === STUB_ID) return "export default {};";
      return null;
    },
    /**
     * @param {string} code
     * @param {string} id
     */
    transform(code, id) {
      const normalized = id.replace(/\\/g, "/").split("?")[0];
      if (normalized.endsWith("/occt-import-js/dist/occt-import-js.js")) {
        return { code: patchOcctNoEval(code), map: null };
      }
      return null;
    },
  };
}

// https://astro.build/config
export default defineConfig({
  site: "https://brob.uk",
  session: false,
  integrations: [sitemap()],
  adapter: cloudflare({
    imageService: "passthrough",
  }),
  vite: {
    plugins: [occtBrowserNodeShims()],
    build: {
      cssMinify: "esbuild",
      // Lazy-loaded Terminal VFS source bundle (~1.37 MB) loads only on VFS commands/tab completion; not in landing critical path
      chunkSizeWarningLimit: 1500,
    },
    define: {
      "import.meta.env.PUBLIC_GIT_COMMIT_DATE": JSON.stringify(gitCommitDate),
      "import.meta.env.PUBLIC_GIT_COMMIT_HASH": JSON.stringify(gitCommitHash),
      "import.meta.env.PUBLIC_GIT_COMMIT_SHORT_HASH": JSON.stringify(gitCommitShortHash),
    },
  },
});
