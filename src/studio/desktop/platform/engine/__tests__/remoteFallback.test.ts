import { describe, expect, it } from 'vitest';
import { readsOverNetwork, withRemoteFallback } from '../remoteFallback';

type Handle = Parameters<typeof withRemoteFallback>[0];

function fake(label: string, log: string[]): Handle {
    return {
        query: async (sql) => (log.push(`${label} query ${sql}`), { columns: [], rowCount: 0, rows: [] }),
        queryArrow: async (sql) => (log.push(`${label} arrow ${sql}`), { columns: [], rowCount: 0 }),
        registerFile: async (name) => void log.push(`${label} file ${name}`),
        registerFileURL: async (name) => void log.push(`${label} url ${name}`),
        readFile: async () => new Uint8Array(),
        dropFile: async (name) => void log.push(`${label} drop ${name}`),
        close: async () => void log.push(`${label} close`),
    };
}

describe('readsOverNetwork', () => {
    it('is true for scans of remote files and S3 settings', () => {
        for (const sql of [
            "SELECT * FROM read_parquet('https://example.test/a.parquet')",
            "SELECT * FROM read_parquet(['s3://bucket/a.parquet', 's3://bucket/b.parquet'])",
            "select * from 'hf://datasets/x/y.parquet'",
            "SELECT 1 FROM t JOIN 'https://example.test/b.csv' USING (id)",
            "SET GLOBAL s3_region = 'eu-west-1'",
        ]) {
            expect(readsOverNetwork(sql), sql).toBe(true);
        }
    });

    it('is false for local reads, and for addresses that are only data', () => {
        for (const sql of [
            "SELECT * FROM read_csv_auto('sales.csv')",
            "SELECT * FROM t WHERE url = 'https://example.test'",
            "SELECT count(*) FROM t WHERE link LIKE 'http://%'",
            "SELECT 's3://not-a-scan' AS note",
        ]) {
            expect(readsOverNetwork(sql), sql).toBe(false);
        }
    });
});

describe('withRemoteFallback', () => {
    it('stays on the native engine for local files', async () => {
        const log: string[] = [];
        const engine = withRemoteFallback(fake('native', log), async () => fake('web', log));
        await engine.registerFile('a.csv', new Blob(['x']));
        await engine.query('SELECT * FROM a');
        await engine.close();
        expect(log).toEqual(['native file a.csv', 'native query SELECT * FROM a', 'native close']);
    });

    it('moves to the web engine once, with the files registered so far', async () => {
        const log: string[] = [];
        let opened = 0;
        const engine = withRemoteFallback(fake('native', log), async () => (opened++, fake('web', log)));
        await engine.registerFile('a.csv', new Blob(['x']));
        await engine.registerFile('gone.csv', new Blob(['x']));
        await engine.dropFile('gone.csv');
        log.length = 0;
        await Promise.all([engine.registerFileURL('r.parquet', 'https://example.test/r.parquet'), engine.query("SET s3_region = 'x'")]);
        await engine.query('SELECT 1');
        await engine.close();
        expect(opened).toBe(1);
        expect(log.slice(0, 2)).toEqual(['web file a.csv', 'native close']);
        expect(log).toContain('web url r.parquet');
        expect(log).toContain('web query SELECT 1');
        expect(log.at(-1)).toBe('web close');
        expect(log.filter((line) => line.startsWith('native'))).toEqual(['native close']);
    });
});
