// The IDE's Vite config on its own port and dependency cache, with file watching off, so a test instance neither
// disturbs `npm run dev` nor reloads when other sessions edit the tree (docs/native-port/11 section 3).
//   npx vite --config scripts/real/vite.test.config.mjs --configLoader native
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const base = (await import(pathToFileURL(join(import.meta.dirname, '..', '..', 'vite.config.ts')).href)).default;

export default async (env) => {
    const config = await (typeof base === 'function' ? base(env) : base);
    return { ...config, cacheDir: process.env.DLWAY_TEST_VITE_CACHE || join(tmpdir(), 'dlway-test-vite-cache'), server: { ...config.server, port: 5199, strictPort: true, watch: null } };
};
