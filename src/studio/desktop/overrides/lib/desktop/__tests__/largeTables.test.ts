import { describe, expect, it } from 'vitest';
import { estimateRows, nativeFormat, nativeKind, NATIVE_TABLE_FROM, PAGE_IMPORT_ROWS, PAGE_TABLE_BYTES, PAGE_TABLE_ROWS } from '../largeTables';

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

describe('workbooks', () => {
    it('go to the native reader past the page limits, and OpenDocument sheets always', () => {
        expect(nativeFormat('book.xlsx', 1024, 50)).toBe(false);
        expect(nativeFormat('book.xlsx', PAGE_TABLE_BYTES + 1, null)).toBe(true);
        expect(nativeFormat('book.xlsb', 1024, PAGE_TABLE_ROWS + 1)).toBe(false);
        expect(nativeFormat('book.XLS', 1024, PAGE_TABLE_ROWS + 2)).toBe(true);
        expect(nativeFormat('sheet.ods', 10, null)).toBe(true);
        expect(nativeFormat('data.csv', PAGE_TABLE_BYTES * 4, null)).toBe(false);
    });
});

describe('SQLite, Arrow and NumPy files', () => {
    it('go to the native reader past the page limits (their rows have no header row)', () => {
        expect(nativeFormat('shop.sqlite', 1024, 10)).toBe(false);
        expect(nativeFormat('shop.db', PAGE_TABLE_BYTES + 1, null)).toBe(true);
        expect(nativeFormat('frame.feather', 1024, PAGE_IMPORT_ROWS)).toBe(false);
        expect(nativeFormat('frame.arrow', 1024, PAGE_IMPORT_ROWS + 1)).toBe(true);
        // The page's import keeps 100,000 rows of these, so a table of 150,000 goes native, where the page would have kept two thirds of it.
        expect(nativeFormat('shop.sqlite', 1024, 150_000)).toBe(true);
        expect(nativeFormat('shop.sqlite3', 1024, PAGE_IMPORT_ROWS)).toBe(false);
        expect(nativeFormat('frame.feather', 1024, PAGE_TABLE_ROWS)).toBe(true);
        // A NumPy array is not cut at import: it keeps the readers' limit.
        expect(nativeFormat('x.npy', 1024, PAGE_IMPORT_ROWS + 1)).toBe(false);
        expect(nativeFormat('x.npy', 1024, PAGE_TABLE_ROWS + 1)).toBe(true);
        expect(nativeFormat('x.NPY', PAGE_TABLE_BYTES + 1, null)).toBe(true);
        expect(nativeFormat('weights.npz', PAGE_TABLE_BYTES * 4, null)).toBe(false);
    });
});
