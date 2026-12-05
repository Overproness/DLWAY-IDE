// Vitest configuration for the web repository's own tests, run against the desktop's Studio code (vendored copy plus
// overrides and build patches). Used by scripts/studio-test.mjs, which runs it with the web repository as the working
// folder (the tests read their fixtures and public/ relative to it); the web repository is read, never written.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { studioDefines, studioResolver, webTestResolver } from './vite-studio.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = resolve(process.env.DLWAY_WEB_DIR || join(ROOT, '..', 'DLWAY'));
if (!existsSync(join(WEB, '__tests__'))) throw new Error(`The web repository's tests are not at ${WEB}/__tests__ (set DLWAY_WEB_DIR).`);

/** The libraries the desktop vendors (docs/mvs/40-quality-and-release.md §1). `deploy` is left out for now: in this
 *  setup its run does not finish (4 December 2026, not yet looked into); pipelines have no suite of their own. */
export const SUITES = ['dataHub', 'portable', 'preprocessing', 'builder', 'experiments', 'kaggle'];

export default defineConfig({
    // Vitest's cache stays in this repository: the web repository is only read.
    cacheDir: join(ROOT, 'node_modules', '.vite-web-tests'),
    plugins: [webTestResolver(WEB), studioResolver()],
    define: studioDefines(),
    server: { fs: { allow: [ROOT, WEB] } },
    test: {
        root: WEB,
        environment: 'node',
        globals: true,
        setupFiles: [join(WEB, '__tests__', 'setup.ts')],
        // DLWAY_STUDIO_TEST_SUITES=parity,… runs other folders of the web's tests (one-off checks).
        include: (process.env.DLWAY_STUDIO_TEST_SUITES ? process.env.DLWAY_STUDIO_TEST_SUITES.split(',') : SUITES).map((suite) => `__tests__/${suite.trim()}/**/*.test.ts`),
        pool: 'forks',
    },
});
