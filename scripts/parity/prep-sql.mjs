#!/usr/bin/env node
// Parity of the SQL tier for PrepFlow / Transform steps (docs/native-port/04 step 2): for each case, the step runs as
// JavaScript (the web's PipelineRunner) on a fixture table, and its folded SQL (the Transform folder: compileSql.ts, or
// the typed folder compileTypedSql.ts) runs in DuckDB-WASM, the browser's engine; both on the vendored code. The JS
// results are written with the SQL to src-tauri/tests/fixtures/prep_sql_cases.json, which a Rust test runs on the
// native engine (DuckDB 1.5.4 in Rust, domain/studio/engine.rs) and holds to the same rows. So a step folds the same
// way in the browser, natively, and as JavaScript.
//
//   node scripts/parity/prep-sql.mjs             run the cases, write the fixture file, report differences. Also writes
//                                                prep_pandas_cases.json (the Data Hub's pandas code for each step, and PrepFlow's Python
//                                                runtime), which scripts/parity/prep-pandas.py runs in a real pandas and holds to the same rows.
//   node scripts/parity/prep-sql.mjs --defaults  print each foldable step's default settings (for writing cases)
//
// A case with `with: [tables]` is a step that reads two tables or more (Compare tables, Consolidate, ...): the first table is the case's `fixture`, the others are named in `with`, and the fold is foldMultiReport
// (a report of values). Such cases are not run through pandas (`pandas: false`).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { studioDefines, studioResolver } from '../vite-studio.mjs';
import { CASES, FIXTURE_CSV, FIXTURES } from './prep-sql-cases.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const VENDOR = join(ROOT, 'src', 'studio', 'vendor');
const OUT = join(ROOT, 'src-tauri', 'tests', 'fixtures', 'prep_sql_cases.json');
const OUT_PANDAS = join(ROOT, 'src-tauri', 'tests', 'fixtures', 'prep_pandas_cases.json');
const FIXTURE = 'fixture.csv';

// DuckDB-WASM through its blocking Node runtime: the same WebAssembly module the Studio runs in a browser.
async function wasmDuckDb() {
    const dist = join(ROOT, 'node_modules', '@duckdb', 'duckdb-wasm', 'dist');
    const duckdb = createRequire(join(ROOT, 'package.json'))(join(dist, 'duckdb-node-blocking.cjs'));
    const bundles = {
        mvp: { mainModule: join(dist, 'duckdb-mvp.wasm'), mainWorker: join(dist, 'duckdb-node-mvp.worker.cjs') },
        eh: { mainModule: join(dist, 'duckdb-eh.wasm'), mainWorker: join(dist, 'duckdb-node-eh.worker.cjs') },
    };
    const db = await duckdb.createDuckDB(bundles, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
    await db.instantiate(() => {});
    db.open({});
    return db;
}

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

/** A value as both sides print it: null, or text; numbers compared as numbers by the reader of the file. */
const cell = (value) => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : String(value);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (value instanceof Date) return value.toISOString();
    return String(value);
};
const rowsOfFrame = (frame, moment) => {
    const rows = [];
    // `moment[k]`: column k is one both sides call a date, printed as the moment it names, in ms (a step in memory may hold the text of a date where the engine gives ms; D-65, docs/mvs/decisions.md).
    const read = (value) => (value === null || value === undefined ? null : String(readDate(value, true)));
    for (let r = 0; r < frame.rowCount; r++) rows.push(frame.columns.map((c, k) => (moment?.[k] ? read(c.values[r]) : cell(c.values[r]))));
    return { columns: frame.columns.map((c) => c.name), rows };
};
/** The columns that both frames call a date. */
const datesOf = (a, b) => a.columns.map((c, k) => c.type === 'datetime' && b.columns[k]?.type === 'datetime');
const same = (a, b) => {
    if (a === null || b === null) return a === b;
    const x = Number(a);
    const y = Number(b);
    if (a.trim() !== '' && b.trim() !== '' && Number.isFinite(x) && Number.isFinite(y)) return Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
    return a === b;
};
const key = (row) => JSON.stringify(row);
function compare(expected, actual, ordered) {
    if (JSON.stringify(expected.columns) !== JSON.stringify(actual.columns)) return `columns ${JSON.stringify(actual.columns)} ≠ ${JSON.stringify(expected.columns)}`;
    if (expected.rows.length !== actual.rows.length) return `${actual.rows.length} rows ≠ ${expected.rows.length}`;
    const a = ordered ? expected.rows : [...expected.rows].sort((p, q) => key(p).localeCompare(key(q)));
    const b = ordered ? actual.rows : [...actual.rows].sort((p, q) => key(p).localeCompare(key(q)));
    for (let r = 0; r < a.length; r++) for (let c = 0; c < a[r].length; c++) if (!same(a[r][c], b[r][c])) return `row ${r} ${expected.columns[c]}: ${JSON.stringify(b[r][c])} ≠ ${JSON.stringify(a[r][c])}`;
    return null;
}

let readDate;
try {
    const load = (rel) => server.ssrLoadModule(join(VENDOR, rel));
    await load('lib/ml/preprocessing/transforms/index.ts');
    const registry = await load('lib/ml/preprocessing/registry.ts');
    if (process.argv.includes('--defaults')) {
        const { isTransformFoldable } = await load('lib/dataHub/transform/compileSql.ts');
        const { isTypedFoldable } = await load('lib/dataHub/transform/compileTypedSql.ts');
        for (const t of registry.getAllTransforms()) if (isTransformFoldable(t.id) || isTypedFoldable(t.id)) console.log(t.id, JSON.stringify(registry.defaultParams(t.id)));
        process.exit(0);
    }
    const { compileSteps } = await load('lib/dataHub/transform/compileSql.ts');
    const { compilePandasSteps } = await load('lib/dataHub/transform/codegen/pandas.ts');
    const { PYTHON_RUNTIME } = await load('lib/ml/preprocessing/pythonCodeGenerator.ts');
    const { foldTypedStep } = await load('lib/dataHub/transform/compileTypedSql.ts');
    const { PipelineRunner } = await load('lib/ml/preprocessing/pipeline.ts');
    const { engineResultToDataFrame } = await load('lib/dataHub/transform/loadDatasetSource.ts');
    const { foldMultiReport } = await load('lib/dataHub/transform/foldReport.ts');
    const { tableRows } = await load('lib/dataHub/engine/duckdb.ts');
    ({ readDate } = await load('lib/ml/preprocessing/transforms/datetime/extractDateParts.ts'));

    const db = await wasmDuckDb();
    const connection = db.connect();
    // The main table and the others a case can name with `fixture` (prep-sql-cases.mjs): each a file the engine reads.
    const tables = { main: { file: FIXTURE, csv: FIXTURE_CSV } };
    for (const [key, csv] of Object.entries(FIXTURES)) tables[key] = { file: `fixture-${key}.csv`, csv };
    for (const t of Object.values(tables)) db.registerFileBuffer(t.file, new TextEncoder().encode(t.csv));
    const query = (sql) => {
        const table = connection.query(sql);
        const rows = tableRows(table);
        return { columns: table.schema.fields.map((f) => ({ name: f.name, type: String(f.type) })), rowCount: rows.length, rows };
    };
    // The engine the typed folder probes column types with.
    const engine = { query: async (sql) => query(sql), registerFile: async () => {}, close: async () => {} };
    for (const [key, t] of Object.entries(tables)) {
        // the tables `textNumbers` and `lookalikes` are read with every column as text (a column of numbers written as text, which the engine would otherwise read as numbers); the others are read as the engine reads a file
        const allText = key === 'textNumbers' || key === 'lookalikes';
        t.base = allText ? `read_csv('${t.file}', all_varchar = true)` : `read_csv_auto('${t.file}')`;
        t.allText = allText;
        t.frame = engineResultToDataFrame(query(`SELECT * FROM ${t.base}`));
    }

    const out = [];
    const pandas = [];
    const problems = [];
    for (const c of CASES) {
        const table = tables[c.fixture ?? 'main'];
        if (!table) {
            problems.push(`${c.name}: there is no table named ${c.fixture}`);
            continue;
        }
        const { base, frame: baseFrame } = table;
        const step = { id: 's1', transformId: c.step, params: { ...registry.defaultParams(c.step), ...c.params }, enabled: true };
        let sql = null;
        // A case that names other tables with `with` is a step that reads two tables or more (D-62): the first is `fixture`, the others follow, and the result is a report of values, so the query needs no file.
        const others = (c.with ?? []).map((name) => tables[name]);
        if (others.some((o) => !o)) {
            problems.push(`${c.name}: there is no table named ${c.with.join(', ')}`);
            continue;
        }
        if (others.length > 0) {
            const multi = await foldMultiReport(step, [table, ...others].map((t) => ({ sql: `SELECT * FROM ${t.base}` })), engine);
            if (multi?.sql) sql = multi.sql;
        } else {
            const compiled = compileSteps([step], base);
            if (compiled.sql && compiled.blockedAtStepId === null) sql = compiled.sql;
            else {
                const typed = await foldTypedStep(step, `SELECT * FROM ${base}`, engine);
                if (typed?.sql) sql = typed.sql;
            }
        }
        // A case that says `inMemory` is a step that must stay in memory with these settings (it is not folded, so no SQL is held to it); it is still run through pandas.
        const inMemory = c.inMemory === true;
        if (inMemory && sql) {
            problems.push(`${c.name}: folds, though the case says it stays in memory`);
            continue;
        }
        if (!sql && !inMemory) {
            problems.push(`${c.name}: does not fold with these settings (the table's columns: ${baseFrame.columns.map((col) => `${col.name} ${col.type}`).join(', ')})`);
            continue;
        }
        const pipeline = { id: 'parity', name: 'parity', steps: [step], fittedStates: {}, version: 1, createdAt: 0, updatedAt: 0 };
        const js = await PipelineRunner.fitTransform(pipeline, baseFrame, { strict: true, ...(others.length > 0 ? { secondaryInputs: { [step.id]: others.map((o) => o.frame) } } : {}) });
        if (js.failedStepId) {
            problems.push(`${c.name}: the JavaScript step failed: ${js.failedError}`);
            continue;
        }
        const expectedText = rowsOfFrame(js.df);
        const ordered = c.ordered !== false;
        let expected = expectedText;
        if (!inMemory) {
            const wasmFrame = engineResultToDataFrame(query(sql));
            const moments = datesOf(js.df, wasmFrame);
            if (moments.some(Boolean)) expected = rowsOfFrame(js.df, moments);
            const wasm = rowsOfFrame(wasmFrame, moments);
            const diff = compare(expected, wasm, ordered);
            if (diff) problems.push(`${c.name}: DuckDB-WASM differs from JavaScript: ${diff}`);
            // `expected` is the JavaScript step's result; `wasm` the browser engine's. The native engine is held to `wasm` (same
            // DuckDB), and to `expected` where the two agree; a JavaScript/SQL difference is the web's to settle (reported above).
            out.push({ name: c.name, step: c.step, sql: sql.split(table.file).join('{fixture}'), ...(c.fixture ? { fixture: c.fixture } : {}), ...(c.with ? { with: c.with } : {}), ordered, expected, wasm, wasmMatches: !diff });
        }
        // The same step as pandas: the Data Hub's generated code (null when it does not write the step), and PrepFlow's runtime, which takes the step's settings.
        const generated = compilePandasSteps([step], `pd.read_csv("${table.file}")`);
        if (c.pandas !== false) pandas.push({ name: c.name, step: c.step, params: step.params, fixture: table.file, ...(table.allText ? { allText: true } : {}), ordered, expected: expectedText, code: generated.blockedAtStepId === null ? generated.code : null, runtime: c.prepflowPython !== false });
    }
    connection.close();
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify({ fixtureCsv: FIXTURE_CSV, fixtures: FIXTURES, cases: out }, null, 1)}\n`);
    writeFileSync(OUT_PANDAS, `${JSON.stringify({ fixtureCsv: FIXTURE_CSV, fixtures: Object.fromEntries(Object.entries(FIXTURES).map(([key, csv]) => [`fixture-${key}.csv`, csv])), runtime: PYTHON_RUNTIME, cases: pandas }, null, 1)}\n`);
    const steps = new Set(out.map((c) => c.step));
    console.log(`prep-sql: ${out.length} cases over ${steps.size} steps written to ${OUT.slice(ROOT.length)}; ${out.filter((c) => c.wasmMatches).length} agree in DuckDB-WASM`);
    for (const p of problems) console.log(`  ${p}`);
} finally {
    await server.close();
}
