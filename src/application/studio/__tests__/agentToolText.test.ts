import { describe, expect, it } from 'vitest';
import { inventoryText, profileInput, type InventoryAsset } from '../agentToolText';

const assets: InventoryAsset[] = [
    { id: 'flow1', name: 'Clean iris', type: 'prepFlow', status: 'draft', inputs: ['ds1'] },
    { id: 'dsv_1', name: 'iris.csv, v1', type: 'datasetVersion', status: 'ready', inputs: ['ds1'] },
    { id: 'ds1', name: 'iris.csv', type: 'dataSource', status: 'ready', inputs: [], currentVersionId: 'dsv_1' },
];

describe("the Studio tools' text for models", () => {
    it('lists the inventory by kind, datasets first, with what links the assets', () => {
        const text = inventoryText(assets);
        expect(text.split('\n')).toEqual([
            'Datasets (1):',
            '- iris.csv (id ds1; current version dsv_1)',
            'Dataset versions (1):',
            '- iris.csv, v1 (id dsv_1; a version of iris.csv (ds1))',
            'PrepFlow flows (1):',
            '- Clean iris (id flow1; from iris.csv; draft)',
        ]);
    });

    it("reads a dataset's name as its id, and a version's id given as the dataset as that version of its dataset", () => {
        expect(profileInput({ datasetId: 'dsv_1', versionId: 'latest' }, assets)).toEqual({ datasetId: 'ds1', versionId: 'dsv_1' });
        expect(profileInput({ datasetId: 'Iris.csv', versionId: '1' }, assets)).toEqual({ datasetId: 'ds1' });
        expect(profileInput({ datasetId: 'other.csv' }, assets)).toEqual({ datasetId: 'other.csv' });
        expect(profileInput({ datasetId: 'ds1', versionId: 'dsv_1' }, assets)).toEqual({ datasetId: 'ds1', versionId: 'dsv_1' });
    });
});
