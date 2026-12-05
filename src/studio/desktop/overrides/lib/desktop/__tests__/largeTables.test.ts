import { describe, expect, it } from 'vitest';
import { estimateRows, nativeKind, NATIVE_TABLE_FROM } from '../largeTables';

const sample = 'id,city,amount\n' + '1,Lahore,10.5\n'.repeat(999) + '2,Kar';

describe('very large text tables', () => {
    it('estimates the rows of a file from its first lines', () => {
        const bytes = 15 + 14 * 999;
        expect(estimateRows(sample, bytes)).toBe(1000);
        expect(estimateRows(sample, bytes * 50_000)).toBe(50_000_000);
        expect(estimateRows('no line end', 10_000)).toBe(0);
    });

    it('converts only a CSV, TSV or JSON-lines file with more rows than the Data Hub can index', () => {
        const huge = 2 * 1024 ** 3;
        expect(nativeKind('big.csv', huge, sample)).toBe('csv');
        expect(nativeKind('big.ndjson', huge, sample)).toBe('jsonl');
        expect(nativeKind('big.xlsx', huge, sample)).toBeNull();
        // Wide rows: 2 GB of 2 kB lines is a million rows, which the Data Hub imports as it is.
        expect(nativeKind('wide.csv', huge, `h\n${'x'.repeat(2047)}\n${'x'.repeat(2047)}\n`)).toBeNull();
        expect(nativeKind('small.csv', NATIVE_TABLE_FROM - 1, sample)).toBeNull();
    });
});
