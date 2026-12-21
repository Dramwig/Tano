import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Collapse the many shared chunks reachable from the shell without pulling
// dynamic contribution imports or the editor into the recovery entry.
let startup: Set<string> | undefined;

export default defineConfig({
  optimizeDeps: {
    exclude: ['@tano.page/execution', '@tano.page/workbench', '@tano.page/workspace', '@tano.page/distro-docs'],
    // The dependency scanner does not crawl the excluded workbench (or the editor it
    // imports), so packages first loaded on demand were discovered only when used.
    // Vite then re-optimized and reloaded the whole page, losing in-memory state
    // such as the print preview's scroll position. Pre-bundle them at startup.
    include: [
      '@milkdown/kit/ctx',
      '@xmldom/xmldom',
      'cfb',
      'd3-force',
      'html-to-image',
      'ical.js',
      'jspdf',
      'js-md5',
      'mammoth/mammoth.browser',
      'mermaid',
      'papaparse',
      'pdfjs-dist',
      'turndown',
      'turndown-plugin-gfm',
      'xlsx',
    ],
  },
  resolve: {
    // The browser export creates a DOM element at module load. Markdown also
    // runs in a Worker, so use the package's DOM-free entity lookup in both.
    alias: { 'decode-named-character-reference': require.resolve('decode-named-character-reference') },
  },
  plugins: [
    vue(),
    {
      name: 'preload-workbench',
      transformIndexHtml(_, { bundle }) {
        // Fetch and compile in parallel with startup paint. Execution stays behind
        // the existing dynamic import and its recovery boundary.
        return Object.values(bundle ?? {}).flatMap(chunk =>
          chunk.type === 'chunk' && (/^(workbench|start)$/.test(chunk.name) ||
            (process.env.VITE_TANO_CHANNEL !== 'dev' && /^MarkdownEditor(?:\.vue.*)?$/.test(chunk.name)))
            ? [{ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: '/' + chunk.fileName } }]
            : []);
      },
    },
    {
      name: 'isolated-dev-cache',
      config(config, { command }) {
        // Concurrent browser and desktop servers must not overwrite each other's bundles.
        if (command === 'serve') {
          return { cacheDir: `node_modules/.vite/dev-${config.server?.port ?? 43841}` };
        }
      },
    },
  ],
  server: {
    host: process.env.TAURI_DEV_HOST || '127.0.0.1', port: 43841, strictPort: true,
    // Transform the startup path while Tauri compiles, rather than making the
    // first WebView navigation wait for the entire workbench module waterfall.
    warmup: { clientFiles: ['./src/main.ts', './src/start.ts', '../../packages/distro-docs/src/App.vue'] },
    watch: {
      // Tauri watches native sources itself; Rust build artifacts can be locked on Windows.
      ignored: ['**/src-tauri/**'],
    },
  },
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        // Shared Markdown parsers also serve the workspace picker. Do not pull the
        // entire editor into startup just because it shares those dependencies.
        onlyExplicitManualChunks: true,
        manualChunks(id, { getModuleIds, getModuleInfo }) {
          if (!startup) {
            const ids = [...getModuleIds()];
            const collect = (roots: string[]) => {
              const seen = new Set(roots);
              for (const name of seen) {
                for (const dep of getModuleInfo(name)?.importedIds ?? []) seen.add(dep);
              }
              return seen;
            };
            startup = collect(ids.filter(name => /\/(apps\/client\/src\/start\.ts|packages\/(distro-docs|workbench)\/src\/(App\.vue|kernel-host\/index\.ts))$/.test(name)));
            for (const name of collect(ids.filter(name => getModuleInfo(name)?.isEntry))) startup.delete(name);
          }
          if (startup.has(id)) return 'workbench';
          if (id.replaceAll('\\', '/').includes('/node_modules/@milkdown/')) return 'editor';
        },
      },
    },
  },
});
