#!/usr/bin/env node
// The engine comparison runner (docs/native-port/11 section 1): the native engine (src-tauri/src/domain/studio/engine.rs)
// against DuckDB-WASM, the engine the website uses, on the same SQL and files. Results are compared as the web code
// sees them: column names, Arrow type strings, and rows coerced by the web's own `tableRows`.
//
//   node scripts/parity/engine.mjs          type and function queries; exits 1 when a result differs unexpectedly
//   node scripts/parity/engine.mjs bench    timings on 2 million rows (uses a release build of the tests)
//
// The native half is the ignored Rust test `domain::studio::engine_parity`, run through cargo (CARGO_TARGET_DIR is
// passed through, so run it with your own build folder if another build is running). Known differences are listed
// in KNOWN below (docs/mvs/decisions.md D-11).
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const IDE = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]+$/, '');
const require = createRequire(`${IDE}/package.json`);
const arrow = require('apache-arrow');
const ts = require('typescript');
const duckdb = require(`${IDE}/node_modules/@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs`);
const bench = process.argv[2] === 'bench';
const work = join(process.env.DLWAY_PARITY_DIR || join(tmpdir(), 'dlway-parity'), bench ? 'bench' : 'engine');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// The web's own cell coercion, from the vendored file.
const source = readFileSync(`${IDE}/src/studio/vendor/lib/dataHub/engine/duckdb.ts`, 'utf8');
const wanted = source.slice(source.indexOf('export function coerceCell'), source.indexOf('// Wraps one arrow.Table column'));
const module_ = { exports: {} };
new Function('exports', ts.transpileModule(wanted, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(module_.exports);
const { tableRows } = module_.exports;

const csv = join(work, 'sales.csv');
const json = join(work, 'items.jsonl');
const rows = bench ? 2_000_000 : 50;
{
    const cities = ['Lahore', 'Karachi', 'Islamabad', 'Quetta', 'Peshawar'];
    const lines = ['id,city,amount,price,when,flag,note'];
    for (let i = 0; i < rows; i++) {
        const note = i % 7 === 0 ? '' : `n${(i * 7919) % 100003}`;
        lines.push(`${i},${cities[(i * 31) % 5]},${(i * 17) % 1000},${(((i * 13) % 10000) / 100).toFixed(2)},2025-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')} 10:${String(i % 60).padStart(2, '0')}:00,${i % 3 === 0},${note}`);
    }
    writeFileSync(csv, lines.join('\n') + '\n');
    writeFileSync(json, Array.from({ length: 30 }, (_, i) => JSON.stringify({ id: i, tags: ['a', 'b'].slice(0, i % 3), meta: { score: i / 4 }, name: i % 5 ? `item ${i}` : null })).join('\n'));
}
const files = [{ name: 'sales.csv', path: csv }, { name: 'items.jsonl', path: json }];
const S = "read_csv_auto('sales.csv')";

const typeQueries = [
    "SELECT 1::TINYINT a, 2::SMALLINT b, 3::INTEGER c, 4::BIGINT d, 5::HUGEINT e, 6::UTINYINT f, 7::USMALLINT g, 8::UINTEGER h, 9::UBIGINT i",
    "SELECT 9223372036854775807::BIGINT big, 170141183460469231731687303715884105727::HUGEINT huge, sum(x) s, avg(x) av FROM (VALUES (1::BIGINT),(2)) t(x)",
    "SELECT 1.5::FLOAT f, 2.25::DOUBLE d, 'nan'::DOUBLE n, 'inf'::DOUBLE i, 100.00::DECIMAL(10,2) m, -12.345::DECIMAL(10,3) neg, 1.5 * 1.1 AS p",
    "SELECT true t, false f, NULL n, 'héllo ✓' s, '\\x41\\x42'::BLOB b",
    "SELECT DATE '2020-02-29' d, TIME '23:59:59.5' t, TIMESTAMP '2020-01-02 03:04:05.123456' ts, TIMESTAMPTZ '2020-01-02 03:04:05+05' tz, TIMESTAMP_S '2020-01-02 03:04:05' s, TIMESTAMP_MS '2020-01-02 03:04:05.123' ms, TIMESTAMP_NS '2020-01-02 03:04:05.123456789' ns",
    "SELECT INTERVAL '1 year 2 days 3 seconds' i",
    "SELECT '550e8400-e29b-41d4-a716-446655440000'::UUID u, 'b'::ENUM('a','b') e",
    "SELECT [1,2,NULL] l, {'a': 1, 'b': 'x'} s, MAP {'k': 2} m, [[1],[2,3]] nested, [1,2,3]::INTEGER[3] arr",
    "SELECT 1 AS a, 'x' AS b WHERE false",
    `SELECT * FROM ${S} ORDER BY id`,
    `DESCRIBE SELECT * FROM ${S}`,
    `SELECT city, count(*) n, sum(amount) total, avg(price) ap, min("when") lo, max("when") hi, count(DISTINCT note) d, median(amount) med, quantile_cont(price, 0.9) q, stddev_samp(price) sd FROM ${S} GROUP BY city ORDER BY city`,
    `SELECT string_agg(note, '|' ORDER BY id) FROM ${S} WHERE id < 10`,
    `SELECT histogram(amount % 3) h, approx_count_distinct(note) acd, mode(city) m, list(DISTINCT flag ORDER BY flag) fl FROM ${S}`,
    `SELECT * FROM (SELECT * FROM ${S}) AS __all USING SAMPLE reservoir(5 ROWS) REPEATABLE (42)`,
    `SELECT id, row_number() OVER (PARTITION BY city ORDER BY amount, id) r, lag(price) OVER (ORDER BY id) l FROM ${S} ORDER BY id LIMIT 12`,
    "SELECT * FROM read_json_auto('items.jsonl') ORDER BY id",
    `COPY (SELECT * FROM ${S} ORDER BY id) TO 'out.parquet' (FORMAT PARQUET, COMPRESSION ZSTD)`,
    "SELECT count(*) n, sum(price) s FROM read_parquet('out.parquet')",
    "SELECT column_name, column_type FROM (DESCRIBE SELECT * FROM read_parquet('out.parquet'))",
    "SELECT timezone('Asia/Karachi', TIMESTAMPTZ '2020-01-01 10:00:00+00') k, date_trunc('month', DATE '2025-03-17') m, strftime(TIMESTAMP '2025-03-17 09:00:00', '%Y/%m/%d %H') f",
    "SELECT regexp_extract('abc123', '[0-9]+') r, try_cast('x' AS INTEGER) tc, md5('a') h, greatest(1,NULL,3) g",
    "SELECT missing_column FROM read_csv_auto('sales.csv')",
];
const benchQueries = [
    `SELECT count(*) FROM ${S}`,
    `SELECT city, count(*), sum(amount), avg(price), median(amount), count(DISTINCT note) FROM ${S} GROUP BY city ORDER BY city`,
    `CREATE OR REPLACE TABLE sales AS SELECT * FROM ${S}`,
    'SELECT city, flag, count(*), avg(price), stddev_samp(amount), quantile_cont(price, 0.5) FROM sales GROUP BY city, flag ORDER BY city, flag',
    'SELECT * FROM sales ORDER BY note, price DESC, id LIMIT 100',
    'SELECT note, count(*) c FROM sales GROUP BY note ORDER BY c DESC, note LIMIT 10',
    'SELECT count(*) FROM sales a JOIN (SELECT note, max(amount) m FROM sales GROUP BY note) b ON a.note = b.note AND a.amount = b.m',
    `COPY (SELECT * FROM sales) TO 'out.parquet' (FORMAT PARQUET, COMPRESSION ZSTD)`,
    `SELECT * FROM sales LIMIT 200000`,
];
const queries = bench ? benchQueries : typeQueries;
/** Differences that are known and accepted (docs/mvs/decisions.md D-11): the query's index → why. */
const KNOWN = { 5: 'INTERVAL columns: DuckDB-WASM gives Arrow month-day-nano intervals the web shows differently' };
writeFileSync(join(work, 'job.json'), JSON.stringify({ files, queries }));

// ── native ──────────────────────────────────────────────────────────────
// A debug build understates native speed, so timings use a release build of the tests (docs/native-port/11 section 2).
const cargoArgs = ['test', '--lib', ...(bench ? ['--release'] : []), 'domain::studio::engine_parity', '--', '--ignored', '--exact', 'domain::studio::engine_parity::engine_parity_job'];
execFileSync(process.platform === 'win32' ? 'cargo.exe' : 'cargo', cargoArgs, {
    cwd: join(IDE, 'src-tauri'),
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, DLWAY_PARITY_JOB: join(work, 'job.json'), DLWAY_PARITY_OUT: join(work, 'native') },
});
const nativeTimes = JSON.parse(readFileSync(join(work, 'native', 'timings.json'), 'utf8'));

// ── WebAssembly (the engine the website uses), same DuckDB version ──────
const dist = `${IDE}/node_modules/@duckdb/duckdb-wasm/dist`;
const db = await duckdb.createDuckDB(
    { mvp: { mainModule: `${dist}/duckdb-mvp.wasm`, mainWorker: `${dist}/duckdb-node-mvp.worker.cjs` }, eh: { mainModule: `${dist}/duckdb-eh.wasm`, mainWorker: `${dist}/duckdb-node-eh.worker.cjs` } },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
);
await db.instantiate(() => {});
db.open({});
const conn = db.connect();
console.log('wasm version:', conn.query('SELECT version() v').toArray()[0].v);
for (const file of files) db.registerFileBuffer(file.name, new Uint8Array(readFileSync(file.path)));

const show = (value) => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));
let different = 0;
const times = [];
for (let i = 0; i < queries.length; i++) {
    let web;
    const start = performance.now();
    try {
        const table = conn.query(queries[i]);
        times.push(performance.now() - start);
        web = { columns: table.schema.fields.map((f) => `${f.name}:${String(f.type)}`), rows: tableRows(table) };
    } catch (error) {
        times.push(performance.now() - start);
        web = { error: String(error.message ?? error).split('\n')[0] };
    }
    let native;
    const arrowFile = join(work, 'native', `${i}.arrow`);
    if (existsSync(arrowFile)) {
        const table = arrow.tableFromIPC(new Uint8Array(readFileSync(arrowFile)));
        native = { columns: table.schema.fields.map((f) => `${f.name}:${String(f.type)}`), rows: tableRows(table) };
    } else native = { error: readFileSync(join(work, 'native', `${i}.err`), 'utf8').split('\n')[0] };
    if (bench) {
        const ok = !web.error && !native.error;
        console.log(`${String(Math.round(nativeTimes[i])).padStart(7)} ms native ${String(Math.round(times[i])).padStart(7)} ms wasm  ${(times[i] / Math.max(nativeTimes[i], 0.01)).toFixed(1).padStart(5)}x  ${ok ? '' : `FAILED ${native.error ?? web.error}`}  ${queries[i].slice(0, 70)}`);
        continue;
    }
    const same = show(web) === show(native);
    if (!same) {
        const known = KNOWN[i];
        if (!known) different++;
        console.log(`\n${known ? 'KNOWN' : 'DIFF'} #${i}: ${queries[i].slice(0, 110)}${known ? `\n  (${known})` : ''}\n  wasm:   ${show(web).slice(0, 420)}\n  native: ${show(native).slice(0, 420)}`);
    }
}
if (bench) console.log(`csv: ${(statSync(csv).size / 1048576).toFixed(0)} MB, ${rows} rows`);
else console.log(`\n${queries.length - different} of ${queries.length} queries identical or known differences`);
process.exit(!bench && different > 0 ? 1 : 0);
