import { describe, expect, it } from 'vitest';
import { applyMessage, parseNotebook, serializeNotebook, toLines } from '../nbformat';

const sample = JSON.stringify({
    cells: [
        { cell_type: 'markdown', id: 'm1', metadata: {}, source: ['# Title\n', 'text'] },
        { cell_type: 'code', id: 'c1', metadata: { tags: ['x'] }, source: 'print(1)\nx = 2', execution_count: 3, outputs: [{ output_type: 'stream', name: 'stdout', text: ['1\n'] }], attachments: {} },
    ],
    metadata: { kernelspec: { name: 'python3' } },
    nbformat: 4,
    nbformat_minor: 4,
});

describe('notebooks', () => {
    it('reads and writes back what it read', () => {
        const nb = parseNotebook(sample);
        expect(nb.cells.map((c) => [c.cell_type, c.source])).toEqual([['markdown', '# Title\ntext'], ['code', 'print(1)\nx = 2']]);
        const again = JSON.parse(serializeNotebook(nb));
        expect(again.cells[1]).toMatchObject({ cell_type: 'code', id: 'c1', execution_count: 3, metadata: { tags: ['x'] }, source: ['print(1)\n', 'x = 2'], outputs: [{ output_type: 'stream', name: 'stdout', text: ['1\n'] }], attachments: {} });
        expect(again.nbformat_minor).toBe(5);
        // Cell ids need nbformat 4.5, so the minor version is raised; the cells come back the same.
        expect(parseNotebook(serializeNotebook(nb)).cells).toEqual(nb.cells);
    });

    it('an empty file is a new notebook', () => {
        const nb = parseNotebook('');
        expect(nb.cells).toHaveLength(1);
        expect(nb.cells[0].cell_type).toBe('code');
    });

    it('splits sources into lines as nbformat stores them', () => {
        expect(toLines('a\nb\n')).toEqual(['a\n', 'b\n']);
        expect(toLines('a')).toEqual(['a']);
        expect(toLines('')).toEqual([]);
    });

    it('turns kernel messages into outputs, merging a stream', () => {
        let outputs = applyMessage([], 'stream', { name: 'stdout', text: 'a\n' });
        outputs = applyMessage(outputs, 'stream', { name: 'stdout', text: 'b\n' });
        outputs = applyMessage(outputs, 'execute_result', { data: { 'text/plain': '42' }, execution_count: 1 });
        outputs = applyMessage(outputs, 'error', { ename: 'ValueError', evalue: 'bad', traceback: ['tb'] });
        outputs = applyMessage(outputs, 'status', { execution_state: 'idle' });
        expect(outputs).toEqual([
            { output_type: 'stream', name: 'stdout', text: 'a\nb\n' },
            { output_type: 'execute_result', data: { 'text/plain': '42' }, metadata: {}, execution_count: 1 },
            { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['tb'] },
        ]);
    });
});
