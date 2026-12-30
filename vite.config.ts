// Modified for StartupBot.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizePath, searchForWorkspaceRoot, type Connect, type Plugin } from "vite";
import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { rendererNotices } from "./scripts/bundle-notices.mjs";
import { engineRendererGuard } from "./scripts/verify-engine-payload.mjs";
import { DurationSequencer } from "./scripts/testing/duration-sequencer.ts";
import { hostE2eOnly, portableE2eFiles } from "./scripts/testing/host-e2e.ts";
import { zaloAssets } from "./scripts/zalo-app-assets";
import { hostTimeout } from "./server/testing/host-timeout.ts";

// The About dialog's version, inlined at build time: the preload bridge is
// absent in dev.
const { version } = JSON.parse(
  readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf8"),
) as { version: string };

const root = fileURLToPath(new URL(".", import.meta.url));
const workers = Number(process.env.OMB_VITEST_WORKERS) || 1;
const page = (file: string) => fileURLToPath(new URL(file, import.meta.url));

function hostedTabTitle(): Plugin {
  let hosted = false;
  return {
    name: "startupbot-hosted-tab-title",
    configResolved({ env }) { hosted = env.VITE_STARTUPBOT_BROWSER_APP === "1"; },
    generateBundle() {
      if (!hosted) return;
      const indexNowPublicKey = "0f48bb483dcd46219cbea3164515e233";
      this.emitFile({ type: "asset", fileName: `${indexNowPublicKey}.txt`, source: indexNowPublicKey });
      this.emitFile({
        type: "asset", fileName: "startupbot-entry.js",
        source: readFileSync(page("./cloudflare/browser-app/entry-recovery.js"), "utf8"),
      });
    },
    transformIndexHtml(html, { filename }) {
      if (hosted && normalizePath(filename) === normalizePath(page("./index.html"))) {
        return html.replace("<title>StartupBot</title>", '<title>Build Your AI Team</title><script defer src="/startupbot-entry.js"></script>')
          .replace('<div id="root"></div>', `<div id="root">
            <div id="web-opening" style="display:grid;place-content:center;justify-items:center;gap:12px;min-height:100dvh;font:15px system-ui;text-align:center;padding-inline:20px">
              <h1 style="font-size:20px;font-weight:600;margin:0;padding-top:68px;background:url('/startupbot-icon-192.png') center top/56px 56px no-repeat">StartupBot</h1>
              <span id="web-opening-status" role="status">Opening the app</span>
              <progress aria-labelledby="web-opening-status" style="width:140px;height:5px"></progress>
              <span data-reload-help>Use your browser’s reload button to try again.</span>
              <a hidden href="" style="color:inherit;line-height:44px">↻ Reload</a>
            </div>
          </div>`);
      }
    },
  };
}

/** The window's rail of places loads /rail: rail.html, its own small page, in development as from the server. */
function railPage(): Plugin {
  const rewrite: Connect.NextHandleFunction = (req, _res, next) => {
    if (req.url === "/rail" || req.url?.startsWith("/rail?")) req.url = `/rail.html${req.url.slice("/rail".length)}`;
    next();
  };
  return {
    name: "rail-page",
    configureServer: (server) => void server.middlewares.use(rewrite),
    configurePreviewServer: (server) => void server.middlewares.use(rewrite),
  };
}

// Vite resolves lazy imports before tree shaking. Keep the SDK out of the input
// graph as well as the output when this build has no analytics endpoint.
function optionalAnalytics(): Plugin {
  const absent = "\0startupbot:analytics-unconfigured";
  let configured = false;
  return {
    name: "startupbot-optional-analytics",
    enforce: "pre",
    apply: "build",
    configResolved({ env }) {
      configured = Boolean(env.VITE_STARTUPBOT_POSTHOG_TOKEN && env.VITE_STARTUPBOT_POSTHOG_HOST);
    },
    resolveId(id) {
      if (!configured && id === "posthog-js") return absent;
    },
    load(id) {
      if (id === absent) return "export default undefined";
    },
  };
}

function skillDocumentChunk(id: string): string | undefined {
  const path = id.replaceAll("\\", "/");
  const original = /\/skills\/catalog\/([^/]+)\/SKILL\.md\?raw$/.exec(path);
  if (original) return `skill-original-${original[1]}`;
  const localized = /\/skills\/catalog-locales\/([^/]+)\/([^/]+)\.md\?raw$/.exec(path);
  if (localized) return `skill-localized-${localized[1]}-${localized[2]}`;
}

const lazySkillDocuments: Plugin = {
  name: "lazy-skill-documents",
  generateBundle(_, bundle) {
    const documents = new Set<string>();
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk") continue;
      const docs = chunk.moduleIds.filter(id => skillDocumentChunk(id));
      if (!docs.length) continue;
      if (docs.length !== 1 || docs.length !== chunk.moduleIds.length || chunk.isEntry) {
        this.error(`Skill document must load independently: ${docs[0]}`);
      }
      documents.add(chunk.fileName);
    }
    for (const chunk of Object.values(bundle)) {
      if (chunk.type === "chunk" && chunk.imports.some(file => documents.has(file))) {
        this.error(`Static skill document import in ${chunk.fileName}`);
      }
    }
  },
};

const include = [
  "skills/catalog/dataviz/scripts/validate_palette.test.js",
  "evals/**/*.test.ts",
  "server/**/*.test.ts",
  "electron/**/*.test.mjs",
  "src/**/*.test.ts",
  "shared/**/*.test.ts",
  "packages/**/*.test.ts",
  "companion/**/*.test.ts",
  "enterprise/**/*.test.ts",
  "connector/**/*.test.ts",
  "scripts/**/*.test.mjs",
  "scripts/**/*.test.ts",
];

export default defineConfig(({ command, mode }) => ({
  plugins: [react(), tailwindcss(), zaloAssets(), railPage(), hostedTabTitle(), optionalAnalytics(), engineRendererGuard, lazySkillDocuments, rendererNotices],
  build: {
    rollupOptions: {
      input: { index: page("./index.html"), rail: page("./rail.html") },
      output: {
        // A cold page fetched about 200 chunks before its first conversation, half of them under 5 KB: over HTTP/1.1
        // that is a queue of round trips six at a time. Chunks under this size join a chunk loaded with them.
        experimentalMinChunkSize: 10_000,
        // [extname] includes the dot only for files with an extension. NSIS must preserve PDF license filenames.
        assetFileNames: "assets/[name]-[hash][extname]",
        manualChunks(id) {
          const skill = skillDocumentChunk(id);
          if (skill) return skill;
          if (/[\\/]src[\\/]locales[\\/]en\.json$/.test(id)) return "locale-en";
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "vendor-react";
          if (/[\\/]node_modules[\\/]lucide-react[\\/]/.test(id)) return "vendor-icons";
          // Math stays in its own chunk, loaded only when a message has math (ChatMarkdown.tsx).
          if (/[\\/]node_modules[\\/](katex|rehype-katex)[\\/]/.test(id)) return undefined;
          if (/[\\/]node_modules[\\/](react-markdown|remark-|rehype-|micromark|mdast-|hast-|unist-|unified|vfile)[\\/]/.test(id)) return "vendor-markdown";
          if (/[\\/]node_modules[\\/]ag-grid-(community|react)[\\/]/.test(id)) return "vendor-ag-grid";
          if (/[\\/]node_modules[\\/](codemirror|@codemirror|@lezer)[\\/]/.test(id)) return "vendor-codemirror";
          if (/[\\/]node_modules[\\/]@novnc[\\/]/.test(id)) return "vendor-novnc";
          return undefined;
        },
      },
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __STARTUPBOT_RELAY_HOSTS__: JSON.stringify(command === "serve" && mode === "test" && process.env.VITEST === "true" ? "relay1.startupbot.test,relay2.startupbot.test" : process.env.STARTUPBOT_RELAY_HOSTS ?? ""),
    __STARTUPBOT_TEST_RELAY__: JSON.stringify(command === "serve" && mode === "test" && process.env.VITEST === "true"),
  },
  test: {
    // Vitest runs from a clean checkout before the Inbox browser bundles are generated.
    alias: {
      "./inbox-private-crypto.js": page("cloudflare/control-plane/inbox/private.ts"),
      "./inbox-copy-text.js": page("src/lib/clipboard-write.ts"),
      "./pdfjs/pdf.js": page("node_modules/pdfjs-dist/legacy/build/pdf.min.mjs"),
      "./inbox-share-content.js": page("shared/inbox-share.ts"),
      "./inbox-messages.js": page("scripts/testing/inbox-invitation-languages.mjs"),
    },
    environment: "node",
    // Node 25+ defines localStorage before happy-dom. Without this flag the getter
    // shadows the DOM storage, so UI tests see an empty or missing store.
    execArgv: ["--no-experimental-webstorage"],
    include,
    // OMB_VITEST_E2E=host (CI's Windows and macOS shards) leaves the e2e files that run on Linux only, and
    // OMB_VITEST_SKIP the slow e2e files a pull request leaves to main (prDeferredE2e in scripts/ci-scope.mjs).
    exclude: [...configDefaults.exclude, ...(hostE2eOnly() ? portableE2eFiles(root, include) : []),
      ...(process.env.OMB_VITEST_SKIP ?? "").split(/\s+/).filter(Boolean)],
    setupFiles: ["server/testing/setup.ts", "src/testing/all-locales.ts"],
    // One file at a time by default: the suite spawns fake provider CLIs and real
    // harness servers, which a laptop feels. CI sets its runner's count (scripts/ci-scope.mjs).
    fileParallelism: workers > 1,
    maxWorkers: workers,
    // --shard splits the files by recorded CI seconds, not count
    sequence: { sequencer: DurationSequencer },
    retry: 0,
    runner: "./scripts/testing/ci-retry-runner.ts",
    // Doubled on Windows, whose runners are about 1.45x slower.
    testTimeout: hostTimeout(20_000),
    hookTimeout: hostTimeout(30_000),
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    ...(command === "serve" && mode === "test" && process.env.VITEST === "true" ? {
      fs: { allow: [
        searchForWorkspaceRoot(root),
        realpathSync(fileURLToPath(new URL("./node_modules/pdfjs-dist", import.meta.url))),
      ] },
    } : {}),
    // IPv4 explicitly — a bare ::1 bind makes localhost a coin-flip for
    // clients that resolve IPv4 first
    host: "127.0.0.1",
    port: Number(process.env.OMB_UI_PORT) || 5199,
    // packager output lands inside the repo — its HTML files must never
    // trigger dev full-page reloads
    watch: {
      ignored: ["**/release/**", "**/build/**", "**/dist/**", "**/electron/resources/**"],
    },
    // the harness server owns every provider process; the app only ever
    // talks to /api — clients hold no transports
    proxy: {
      "/api": {
        ws: true,
        target: `http://127.0.0.1:${process.env.OMB_PORT || process.env.OGB_PORT || 8799}`,
      },
      "/.well-known/openmausbot/environment": {
        target: `http://127.0.0.1:${process.env.OMB_PORT || process.env.OGB_PORT || 8799}`,
      },
    },
  },
}));
