// Native vs WebAssembly engine inside the app window (docs/native-port/11 section 2; needs a test instance, scripts/real/README.md), end to end (registering the file, queries, results back in JS).
import { start } from '../real/lib.mjs';
const h = await start(process.argv[2]);
const script = (mode) => `(async () => {
    localStorage.setItem('dlway.engine', '${mode}');
    try {
        const { createEngine } = await import('/studio/desktop/overrides/lib/dataHub/engine/index.ts');
        const cities = ['Lahore', 'Karachi', 'Islamabad', 'Quetta', 'Peshawar'];
        const parts = ['id,city,amount,price,flag,note' + String.fromCharCode(10)];
        for (let i = 0; i < 1000000; i++) parts.push(i + ',' + cities[(i * 31) % 5] + ',' + ((i * 17) % 1000) + ',' + (((i * 13) % 10000) / 100).toFixed(2) + ',' + (i % 3 === 0) + ',n' + ((i * 7919) % 100003) + String.fromCharCode(10));
        const file = new File(parts, 'bench-${mode}.csv', { type: 'text/csv' });
        const times = {};
        const time = async (label, work) => { const at = performance.now(); const result = await work(); times[label] = Math.round(performance.now() - at); return result; };
        const engine = await time('open', () => createEngine());
        await time('register file', () => engine.registerFile('bench-${mode}.csv', file));
        await time('load into a table', () => engine.query("CREATE OR REPLACE TABLE bench_${mode} AS SELECT * FROM read_csv_auto('bench-${mode}.csv')"));
        const grouped = await time('group by', () => engine.query('SELECT city, flag, count(*) n, avg(price) p, median(amount) m, count(DISTINCT note) d FROM bench_${mode} GROUP BY city, flag ORDER BY city, flag'));
        await time('sort', () => engine.query('SELECT * FROM bench_${mode} ORDER BY note, price DESC, id LIMIT 100'));
        await time('join', () => engine.query('SELECT count(*) FROM bench_${mode} a JOIN (SELECT note, max(amount) m FROM bench_${mode} GROUP BY note) b ON a.note = b.note AND a.amount = b.m'));
        const big = await time('100k rows to the page', () => engine.query('SELECT * FROM bench_${mode} LIMIT 100000'));
        await time('write parquet', () => engine.query("COPY (SELECT * FROM bench_${mode}) TO 'bench-${mode}.parquet' (FORMAT PARQUET, COMPRESSION ZSTD)"));
        const parquet = await time('read parquet back', () => engine.readFile('bench-${mode}.parquet'));
        await engine.query('DROP TABLE bench_${mode}');
        await engine.dropFile('bench-${mode}.csv');
        await engine.dropFile('bench-${mode}.parquet');
        await engine.close();
        return { engine: document.documentElement.dataset.studioEngine, fileMB: +(file.size / 1048576).toFixed(1), times, check: [grouped.rows.length, JSON.stringify(grouped.rows[0]), big.rowCount, parquet.length > 1000] };
    } finally {
        localStorage.removeItem('dlway.engine');
    }
})()`;
for (const mode of ['native', 'wasm']) h.say(mode, await h.frame(script(mode)));
h.errors();
h.close();
