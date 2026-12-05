import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { oneIdPerFile, studioDefines, studioResolver } from './scripts/vite-studio.mjs';

const DEV_OLLAMA_DEFAULT = 'https://example.invalid';

// Windows: a folder can be opened as `d:\...` (Git Bash's `cd /d/...` does it). Until `net use` returns, Vite keeps that
// spelling and afterwards uses the disk's, so one file gets two ids, React is bundled twice and the window stays blank.
// So work from the folders as the disk spells them.
const HERE = realpathSync.native(import.meta.dirname);
if (process.platform === 'win32') process.chdir(realpathSync.native(process.cwd()));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_OLLAMA_DEV_PROXY || DEV_OLLAMA_DEFAULT;

  return {
    root: './src',
    plugins: [
      studioResolver(),
      oneIdPerFile(),
      // Only the Studio frame's stylesheet imports Tailwind.
      tailwindcss(),
      react(),
      nodePolyfills({
        protocolImports: true,
        include: ['path', 'buffer', 'stream', 'util'],
      }),
    ],
    define: studioDefines(),
    worker: {
      format: 'es' as const,
      plugins: () => [studioResolver(), oneIdPerFile(), nodePolyfills({ protocolImports: true, include: ['path', 'buffer', 'stream', 'util'] })],
    },
    resolve: {
      alias: {
        'fs/promises': resolve(HERE, 'src/shims/node-builtins.ts'),
        fs: resolve(HERE, 'src/shims/node-builtins.ts'),
        child_process: resolve(HERE, 'src/shims/node-builtins.ts'),
        ollama: resolve(HERE, 'node_modules/ollama/dist/browser.mjs'),
      },
    },
    build: {
      outDir: '../dist',
      emptyOutDir: true,
      target: 'es2022',
      cssCodeSplit: true,
      sourcemap: false,
      reportCompressedSize: false,
      chunkSizeWarningLimit: 1500,
      rollupOptions: {
        input: {
          main: resolve(HERE, 'src/index.html'),
          studio: resolve(HERE, 'src/studio.html'),
        },
        output: {
          manualChunks: {
            'monaco': ['monaco-editor', '@monaco-editor/react'],
            'xterm': [
              '@xterm/xterm',
              '@xterm/addon-fit',
              '@xterm/addon-canvas',
              '@xterm/addon-webgl',
              '@xterm/addon-search',
              '@xterm/addon-web-links',
              '@xterm/addon-unicode11',
            ],
            'reactflow': ['reactflow'],
            'markdown': ['marked', 'react-markdown', 'remark-gfm'],
            'tauri': ['@tauri-apps/api', '@tauri-apps/plugin-dialog'],
          },
        },
        onwarn(warning, warn) {
          if (warning.code === 'MODULE_LEVEL_DIRECTIVE') return;
          warn(warning);
        },
      },
    },
    server: {
      port: 5173,
      strictPort: false,
      host: true,
      proxy: {
        '/__ollama': {
          target: proxyTarget,
          changeOrigin: true,
          secure: false,
          rewrite: (path) => path.replace(/^\/__ollama/, ''),
        },
      },
    },
    clearScreen: false,
    envPrefix: ['VITE_', 'TAURI_'],
    base: './',
  };
});
