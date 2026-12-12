#!/usr/bin/env node
// The inventory of PrepFlow / Transform steps for docs/native-port/04 step 1: every registered step, and which native
// path it has today. Loads the vendored Studio code itself (through the same resolver as the build), so the table
// follows the code:
//
//   SQL     the Transform folder compiles it to DuckDB SQL (compileSql.ts `isTransformFoldable`, or the typed
//           compiler compileTypedSql.ts `isTypedFoldable`, or a join / union of two tables, compileMultiInputSql.ts `isMultiInputFoldable`)
//   pandas  Transform's pandas generator emits it (codegen/pandas.ts `isTransformPandasFoldable`), or PrepFlow's
//           Python runtime handles it (pythonCodeGenerator.ts `_apply_step`)
//   tier    the plan's tier for the native port: 1 SQL when it folds; 2 Python when only pandas has it; 3 Rust when
//           neither (the step runs only in JavaScript today)
//
//   node scripts/prep-inventory.mjs [--markdown]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { studioDefines, studioResolver } from './vite-studio.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VENDOR = join(ROOT, 'src', 'studio', 'vendor');

const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: 'error',
    plugins: [studioResolver()],
    define: studioDefines(),
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
});

try {
    const load = (rel) => server.ssrLoadModule(join(VENDOR, rel));
    await load('lib/ml/preprocessing/transforms/index.ts');
    const registry = await load('lib/ml/preprocessing/registry.ts');
    const { isTransformFoldable } = await load('lib/dataHub/transform/compileSql.ts');
    const { isTypedFoldable } = await load('lib/dataHub/transform/compileTypedSql.ts');
    const { isMultiInputFoldable } = await load('lib/dataHub/transform/compileMultiInputSql.ts');
    const { isTransformPandasFoldable } = await load('lib/dataHub/transform/codegen/pandas.ts');
    const python = readFileSync(join(VENDOR, 'lib', 'ml', 'preprocessing', 'pythonCodeGenerator.ts'), 'utf8');
    const prepFlowPython = new Set([...python.matchAll(/step_id == "([a-z0-9-]+)"/g)].map((m) => m[1]));
    for (const m of python.matchAll(/step_id in \(([^)]*)\)/g)) for (const id of m[1].matchAll(/"([a-z0-9-]+)"/g)) prepFlowPython.add(id[1]);

    const rows = registry
        .getAllTransforms()
        .filter((t) => !registry.customTransformIds().includes(t.id))
        .map((t) => {
            const sql = isTransformFoldable(t.id) || isTypedFoldable(t.id) || isMultiInputFoldable(t.id);
            const pandas = isTransformPandasFoldable(t.id) || prepFlowPython.has(t.id);
            return { id: t.id, name: t.name ?? t.label ?? t.id, category: t.category ?? '', sql, pandas, tier: sql ? 1 : pandas ? 2 : 3 };
        })
        .sort((a, b) => a.category.localeCompare(b.category) || a.id.localeCompare(b.id));

    const count = (f) => rows.filter(f).length;
    const summary = {
        steps: rows.length,
        foldsToSql: count((r) => r.sql),
        hasPandas: count((r) => r.pandas),
        tier1Sql: count((r) => r.tier === 1),
        tier2Python: count((r) => r.tier === 2),
        tier3JavaScriptOnly: count((r) => r.tier === 3),
    };
    if (process.argv.includes('--markdown')) {
        console.log(`| Step | Category | SQL today | pandas today | Tier |\n|---|---|---|---|---|`);
        for (const r of rows) console.log(`| \`${r.id}\` ${r.name !== r.id ? r.name : ''} | ${r.category} | ${r.sql ? 'yes' : ''} | ${r.pandas ? 'yes' : ''} | ${r.tier} |`);
        console.log(`\n${JSON.stringify(summary)}`);
    } else {
        console.log(JSON.stringify({ summary, rows }, null, 1));
    }
} finally {
    await server.close();
}
