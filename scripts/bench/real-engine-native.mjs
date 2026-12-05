// The native engine through Tauri's IPC only (docs/native-port/03 step 1; needs a test instance, scripts/real/README.md).
// Unlike real-engine.mjs it imports no source module, so it also runs against a packaged (release) build: the same
// 1M-row CSV is written into the engine's folder through fsx_write, then the same queries run through engine_query.
import { start } from '../real/lib.mjs';
const h = await start(process.argv[2]);
h.say('native engine over IPC', await h.eval(`(async () => {
    const { invoke } = window.__dlwayTauri;
    const cities = ['Lahore', 'Karachi', 'Islamabad', 'Quetta', 'Peshawar'];
    const parts = ['id,city,amount,price,flag,note' + String.fromCharCode(10)];
    for (let i = 0; i < 1000000; i++) parts.push(i + ',' + cities[(i * 31) % 5] + ',' + ((i * 17) % 1000) + ',' + (((i * 13) % 10000) / 100).toFixed(2) + ',' + (i % 3 === 0) + ',n' + ((i * 7919) % 100003) + String.fromCharCode(10));
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    const times = { csvMB: Math.round(bytes.length / 1048576) };
    const time = async (label, work) => { const at = performance.now(); const result = await work(); times[label] = Math.round(performance.now() - at); return result; };
    const session = await time('open', () => invoke('engine_open'));
    await time('write file', async () => {
        const target = await invoke('engine_register', { name: 'bench-native.csv' });
        const id = await invoke('fsx_write_open', { path: target, keepExisting: false });
        const chunk = 8 * 1024 * 1024;
        for (let at = 0; at < bytes.length; at += chunk) await invoke('fsx_write', bytes.subarray(at, Math.min(at + chunk, bytes.length)), { headers: { 'x-session': String(id), 'x-position': String(at) } });
        await invoke('fsx_write_close', { session: id });
    });
    const q = (sql) => invoke('engine_query', { session, sql });
    await time('load into a table', () => q("CREATE OR REPLACE TABLE bench_native AS SELECT * FROM read_csv_auto('bench-native.csv')"));
    await time('group by', () => q('SELECT city, flag, count(*) n, avg(price) p, median(amount) m, count(DISTINCT note) d FROM bench_native GROUP BY city, flag ORDER BY city, flag'));
    await time('sort', () => q('SELECT * FROM bench_native ORDER BY note, price DESC, id LIMIT 100'));
    await time('join', () => q('SELECT count(*) FROM bench_native a JOIN (SELECT note, max(amount) m FROM bench_native GROUP BY note) b ON a.note = b.note AND a.amount = b.m'));
    const big = await time('100k rows to the page (Arrow bytes)', () => q('SELECT * FROM bench_native LIMIT 100000'));
    times.arrowMB = Math.round((big.byteLength ?? big.length ?? 0) / 1048576 * 10) / 10;
    await time('parquet write', () => q("COPY bench_native TO 'bench-native.parquet' (FORMAT parquet)"));
    await q('DROP TABLE bench_native');
    await invoke('engine_close', { session });
    await invoke('engine_drop', { name: 'bench-native.csv' });
    return times;
})()`));
h.errors();
h.close();
