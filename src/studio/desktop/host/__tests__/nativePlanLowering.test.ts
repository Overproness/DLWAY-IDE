import { describe, expect, it } from 'vitest';
import { lowerPipeline, stepOrder, type DatasetFile, type LoweringDeps, type LoweringEdge, type LoweringInput, type LoweringNode } from '../nativePlanLowering';

const sales: DatasetFile = {
    datasetName: 'sales.csv',
    versionNumber: 3,
    file: '.dlway/store/aa',
    format: 'csv',
    reader: "read_csv_auto('@file')",
    stored: { file: '.dlway/store/aa', format: 'csv', extension: '.csv' },
    label: null,
};

function deps(overrides: Partial<LoweringDeps> = {}, datasets: Record<string, DatasetFile> = { sales }): LoweringDeps {
    return {
        timeZone: 'Asia/Karachi',
        safeFileName: (name) => name.replace(/[<>:"|?*/\\]/g, '_'),
        folderPath: (folder) => (folder.includes('..') ? { ok: false, message: 'It must stay inside the project folder.' } : { ok: true, segments: folder.split('/').filter(Boolean) }),
        operationLabel: (id) => (id === 'ml.trainClassical' ? 'Train Classical Model' : id),
        dataset: async (id) => datasets[id] ?? { error: `The dataset ${id} was not found.` },
        recipe: async (_id, _values, base) => ({ name: 'Cleanup', sql: `SELECT * FROM ${base} WHERE amount > 0` }),
        outputName: async (_node, _policy, fallback) => fallback,
        ...overrides,
    };
}

const node = (id: string, operationId: string, config: object = {}): LoweringNode => ({ id, operationId, config: { projectId: 'p', ...config } });
const wire = (from: string, fromPort: string, to: string, toPort: string): LoweringEdge => ({ sourceNodeId: from, sourcePort: fromPort, targetNodeId: to, targetPort: toPort, kind: 'data' });

/** The "Export a cleaned dataset" template: read, the recipe, save as CSV. */
function exportCleaned(save: object = {}, withRecipe = true): LoweringInput {
    const nodes = [
        node('read', 'dataHub.readDataset', { datasetId: 'sales', policy: { policy: 'latestReady' } }),
        ...(withRecipe ? [node('clean', 'dataHub.applyRecipe', { datasetId: 'sales', primary: { policy: 'latestReady' }, recipeAssetId: 'r1' })] : []),
        node('save', 'files.saveToFolder', { folder: 'pipeline-output', onExisting: 'rename', dataFormat: 'csv', ...save }),
    ];
    const edges = withRecipe ? [wire('read', 'output', 'clean', 'primary'), wire('clean', 'output', 'save', 'data')] : [wire('read', 'output', 'save', 'data')];
    return { pipelineId: 'pipelinedef_1', name: 'Export sales', revisionId: 'rev_2', revisionNumber: 2, trigger: null, nodes, edges };
}

describe('lowering a pipeline to a native plan', () => {
    it('lowers "Export a cleaned dataset" to a read, the recipe as SQL and a CSV file', async () => {
        const plan = await lowerPipeline(exportCleaned(), deps(), 42);
        expect(plan.blocked).toBeNull();
        expect(plan.loweredAt).toBe(42);
        expect(plan.steps).toEqual([
            { kind: 'read', id: 'read', title: 'Read sales.csv', file: '.dlway/store/aa', format: 'csv', reader: "read_csv_auto('@file')" },
            { kind: 'sql', id: 'clean', title: 'Apply Cleanup', sql: 'SELECT * FROM "step_read" WHERE amount > 0' },
            // A recipe's result is named as the Studio names its dataset ("<input> (transformed)"), with no version number.
            { kind: 'save', id: 'save', title: 'Save sales.csv (transformed).csv to pipeline-output', from: 'clean', folder: 'pipeline-output', name: 'sales.csv (transformed).csv', format: 'csv', onExisting: 'rename' },
        ]);
    });

    it('saves a dataset with no recipe as the step does: a CSV as its own bytes, named with its version', async () => {
        const plan = await lowerPipeline(exportCleaned({}, false), deps());
        expect(plan.steps[1]).toEqual({ kind: 'save', id: 'save', title: 'Save sales-v3.csv to pipeline-output', from: 'read', folder: 'pipeline-output', name: 'sales-v3.csv', format: 'copy', onExisting: 'rename', source: '.dlway/store/aa' });
        // A Parquet dataset saved as CSV is written as CSV; saved as stored, it is copied.
        const parquet: DatasetFile = { ...sales, datasetName: 'big.parquet', format: 'parquet', reader: "read_parquet('@file')", stored: { file: '.dlway/store/bb', format: 'parquet', extension: '.parquet' } };
        const asCsv = await lowerPipeline(exportCleaned({}, false), deps({}, { sales: parquet }));
        expect(asCsv.steps[1]).toMatchObject({ format: 'csv', name: 'big-v3.csv' });
        const asStored = await lowerPipeline(exportCleaned({ dataFormat: 'original' }, false), deps({}, { sales: parquet }));
        expect(asStored.steps[1]).toMatchObject({ format: 'copy', name: 'big-v3.parquet', source: '.dlway/store/bb' });
        // A recipe's result as stored is Parquet; JSON lines is written too.
        expect((await lowerPipeline(exportCleaned({ dataFormat: 'original' }), deps())).steps[2]).toMatchObject({ format: 'parquet', name: 'sales.csv (transformed).parquet' });
        expect((await lowerPipeline(exportCleaned({ dataFormat: 'ndjson' }), deps())).steps[2]).toMatchObject({ format: 'ndjson', name: 'sales.csv (transformed).ndjson' });
    });

    it('marks the steps that read the newest version of the dataset a "new version" trigger watches, and names a saved copy by the version that will be new', async () => {
        const parquet: DatasetFile = { ...sales, datasetName: 'big.parquet', file: '.dlway/store/pq', format: 'parquet', reader: "read_parquet('@file')", stored: { file: '.dlway/store/csv', format: 'csv', extension: '.csv' } };
        const trigger = { kind: 'datasetVersion', datasetId: 'sales', enabled: true };
        const plan = await lowerPipeline({ ...exportCleaned({ dataFormat: 'original' }, false), trigger, watchedDataset: 'sales' }, deps({}, { sales: parquet }));
        expect(plan.blocked).toBeNull();
        expect(plan.steps[0]).toEqual({ kind: 'read', id: 'read', title: 'Read big.parquet', file: '.dlway/store/pq', format: 'parquet', reader: "read_parquet('@file')", newestOf: 'sales', version: 3, stored: '.dlway/store/csv' });
        expect(plan.steps[1]).toMatchObject({ kind: 'save', format: 'copy', name: 'big-v{version}.csv', source: '.dlway/store/csv' });
        // A CSV with no Parquet copy is read and copied from one file: no separate stored file to follow.
        const csv = await lowerPipeline({ ...exportCleaned({}, false), trigger, watchedDataset: 'sales' }, deps());
        expect(csv.steps[0]).toMatchObject({ newestOf: 'sales', version: 3 });
        expect(csv.steps[0]).not.toHaveProperty('stored');
        expect(csv.steps[1]).toMatchObject({ name: 'sales-v{version}.csv', source: '.dlway/store/aa' });
        // A recipe's result carries no version number in its name; a pinned version, another dataset, or no such trigger follow nothing.
        const recipe = await lowerPipeline({ ...exportCleaned(), trigger, watchedDataset: 'sales' }, deps());
        expect(recipe.steps[0]).toMatchObject({ newestOf: 'sales' });
        expect(recipe.steps[2]).toMatchObject({ name: 'sales.csv (transformed).csv' });
        const pinned = exportCleaned({}, false);
        pinned.nodes[0] = node('read', 'dataHub.readDataset', { datasetId: 'sales', policy: { policy: 'pinned', versionId: 'v1' } });
        expect((await lowerPipeline({ ...pinned, trigger, watchedDataset: 'sales' }, deps())).steps[0]).not.toHaveProperty('newestOf');
        expect((await lowerPipeline({ ...exportCleaned({}, false), trigger, watchedDataset: 'other' }, deps())).steps[0]).not.toHaveProperty('newestOf');
        expect((await lowerPipeline(exportCleaned({}, false), deps())).steps[1]).toMatchObject({ name: 'sales-v3.csv' });
    });

    it('reads a workbook natively in the page\'s time zone, and a recipe step with no input edge reads its own dataset', async () => {
        const book: DatasetFile = { ...sales, datasetName: 'book.xlsx', format: 'xlsx', reader: null, stored: { file: '.dlway/store/cc', format: 'xlsx', extension: '.xlsx' } };
        const input = exportCleaned();
        input.nodes = input.nodes.filter((n) => n.id !== 'read');
        input.edges = input.edges.filter((e) => e.sourceNodeId !== 'read');
        const plan = await lowerPipeline(input, deps({}, { sales: book }));
        expect(plan.steps[0]).toEqual({ kind: 'read', id: 'clean-input', title: 'Read book.xlsx', file: '.dlway/store/aa', format: 'xlsx', reader: null, timeZone: 'Asia/Karachi' });
        expect(plan.steps[1]).toMatchObject({ kind: 'sql', sql: 'SELECT * FROM "step_clean-input" WHERE amount > 0' });
    });

    it('stops at the first step that cannot be lowered, and says which and why', async () => {
        const training = exportCleaned();
        training.nodes.push(node('train', 'ml.trainClassical'));
        training.edges.push(wire('clean', 'output', 'train', 'data'));
        const plan = await lowerPipeline(training, deps());
        expect(plan.steps).toEqual([]);
        expect(plan.blocked).toEqual({ step: 'train', operation: 'ml.trainClassical', reason: 'Train Classical Model runs only in the Studio.' });

        const blockedBy = async (input: LoweringInput, d = deps()) => (await lowerPipeline(input, d)).blocked;
        expect(await blockedBy(exportCleaned({ onExisting: 'append' }))).toMatchObject({ step: 'save', reason: expect.stringContaining('adds to a file') });
        expect(await blockedBy(exportCleaned({ partitionBy: ['region'] }))).toMatchObject({ reason: expect.stringContaining('folders by value') });
        expect(await blockedBy(exportCleaned({ csv: { delimiter: ';' } }))).toMatchObject({ reason: expect.stringContaining('its own settings') });
        expect(await blockedBy(exportCleaned({ dataFormat: 'xlsx' }))).toMatchObject({ reason: 'It saves the table as XLSX, which the page writes.' });
        expect(await blockedBy(exportCleaned({ folder: '../outside' }))).toMatchObject({ step: 'save', reason: 'It must stay inside the project folder.' });
        expect(await blockedBy(exportCleaned({ folder: '' }))).toMatchObject({ reason: expect.stringContaining('Give a folder') });
        expect(await blockedBy(exportCleaned(), deps({ recipe: async () => ({ error: 'The step "Impute with a model" of the recipe Cleanup has no SQL form; the page runs it.' }) }))).toEqual({
            step: 'clean',
            operation: 'dataHub.applyRecipe',
            reason: 'The step "Impute with a model" of the recipe Cleanup has no SQL form; the page runs it.',
        });
        expect(await blockedBy(exportCleaned(), deps({}, { sales: { ...sales, label: 'Confidential' } }))).toMatchObject({ step: 'save', reason: expect.stringContaining('"Confidential"') });
        expect(await blockedBy(exportCleaned(), deps({}, {}))).toMatchObject({ step: 'read', reason: 'The dataset sales was not found.' });
        // Without a file saved there is nothing for a native run to do.
        const noSave = exportCleaned();
        noSave.nodes.pop();
        noSave.edges.pop();
        expect(await blockedBy(noSave)).toMatchObject({ step: 'clean', reason: expect.stringContaining('saves no file') });
        // Steps that pause or carry on after a failure stay with the Studio.
        const paused = exportCleaned();
        paused.nodes[1] = { ...paused.nodes[1], breakpoint: { when: 'always' } };
        expect(await blockedBy(paused)).toMatchObject({ step: 'clean', reason: expect.stringContaining('stops the run') });
        // A parameter problem found before the steps.
        expect(await blockedBy({ ...exportCleaned(), parameterProblem: { step: '', operation: '', reason: 'The parameter "min" needs a number.' } })).toMatchObject({ reason: 'The parameter "min" needs a number.' });
    });

    describe('Read File', () => {
        /** "Read File" (a file of the project folder), then the recipe, then a save: the "new file" template. */
        function arriving(read: object = {}, extra: Partial<LoweringInput> = {}, bindings: Record<string, string> | null = { path: 'file' }): LoweringInput {
            const input = exportCleaned({ dataFormat: 'original' });
            input.nodes[0] = { ...node('read', 'files.readFromFolder', { path: 'incoming/orders.csv', format: 'auto', ...read }), ...(bindings ? { parameterBindings: bindings } : {}) };
            return { ...input, fileParameter: 'file', triggerFolder: 'incoming', ...extra };
        }

        it('reads the file that arrived: the plan holds the folder, the run is given the file, and what is saved is named for it', async () => {
            const plan = await lowerPipeline(arriving(), deps());
            expect(plan.blocked).toBeNull();
            expect(plan.steps[0]).toEqual({ kind: 'read', id: 'read', title: 'Read the file that arrived', file: 'incoming', format: 'csv', reader: null, fromTrigger: true });
            // The recipe's result is saved under the dataset's name, which for the arriving file is the file's own (Rust fills `{file}` in).
            expect(plan.steps[2]).toMatchObject({ kind: 'save', name: '{file} (transformed).parquet' });
            // A step that says the kind of file keeps its reader whatever the file is called.
            const tsv = await lowerPipeline(arriving({ format: 'tsv' }), deps());
            expect(tsv.steps[0]).toMatchObject({ format: 'tsv', reader: "read_csv_auto('@file', delim='\t')", fromTrigger: true });
        });

        it('reads a file at a fixed path as the step does, by its extension', async () => {
            const plan = await lowerPipeline(arriving({ path: 'incoming\\data/orders.tsv' }, {}, null), deps());
            expect(plan.blocked).toBeNull();
            expect(plan.steps[0]).toEqual({ kind: 'read', id: 'read', title: 'Read incoming/data/orders.tsv', file: 'incoming/data/orders.tsv', format: 'tsv', reader: "read_csv_auto('@file', delim='\t')" });
            expect((await lowerPipeline(arriving({ path: 'x/a.ndjson' }, {}, null), deps())).steps[0]).toMatchObject({ format: 'jsonl', reader: "read_json_auto('@file', format='newline_delimited')" });
            expect((await lowerPipeline(arriving({ path: 'x/a.json' }, {}, null), deps())).steps[0]).toMatchObject({ format: 'json', reader: "read_json_auto('@file', format='array')" });
            expect((await lowerPipeline(arriving({ path: 'x/a.parquet' }, {}, null), deps())).steps[0]).toMatchObject({ format: 'parquet', reader: "read_parquet('@file')" });
            // Named for the dataset the step makes: the file without its extension, or the step's own output.
            expect((await lowerPipeline(arriving({ path: 'x/a.csv' }, {}, null), deps())).steps[2]).toMatchObject({ name: 'a (transformed).parquet' });
        });

        it('stops where a native run could not do what the step does', async () => {
            const blockedBy = async (input: LoweringInput) => (await lowerPipeline(input, deps())).blocked;
            expect(await blockedBy(arriving({ path: 'x/a.xlsx' }, {}, null))).toMatchObject({ step: 'read', reason: expect.stringContaining('cannot tell the kind of file') });
            expect(await blockedBy(arriving({ path: '../x/a.csv' }, {}, null))).toMatchObject({ step: 'read', reason: 'It must stay inside the project folder.' });
            expect(await blockedBy(arriving({ path: '' }, {}, null))).toMatchObject({ step: 'read', reason: 'It has no file to read.' });
            // Another setting of the step takes the arriving file's path: only the Studio knows what to do with that.
            expect(await blockedBy(arriving({}, {}, { path: 'file', format: 'file' }))).toMatchObject({ step: 'read', reason: expect.stringContaining('other than the file') });
            expect(await blockedBy(arriving({ format: 'xlsx' }))).toMatchObject({ step: 'read', reason: expect.stringContaining('XLSX') });
            expect(await blockedBy(arriving({}, { triggerFolder: undefined }))).toMatchObject({ step: 'read', reason: expect.stringContaining('names no folder') });
        });
    });

    it('orders the steps by their edges and finds a loop', () => {
        const a = node('a', 'x');
        const b = node('b', 'x');
        const c = node('c', 'x');
        expect(stepOrder([c, b, a], [wire('a', 'o', 'b', 'i'), { ...wire('b', 'o', 'c', 'i'), kind: 'control' }])?.map((n) => n.id)).toEqual(['a', 'b', 'c']);
        expect(stepOrder([a, b], [wire('a', 'o', 'b', 'i'), wire('b', 'o', 'a', 'i')])).toBeNull();
    });
});
