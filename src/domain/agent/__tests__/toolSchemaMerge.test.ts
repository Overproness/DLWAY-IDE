import { describe, expect, it } from 'vitest';
import { mergeToolSchema } from '../toolSchemaMerge';

describe('mergeToolSchema', () => {
    it('keeps the exact schema and adds missing descriptions', () => {
        const merged = mergeToolSchema(
            {
                $schema: 'https://json-schema.org/draft/2020-12/schema',
                type: 'object',
                properties: { datasetId: { type: 'string' }, versionId: { type: 'string', description: 'own' } },
                required: ['datasetId'],
                additionalProperties: false,
            },
            { type: 'object', properties: { datasetId: { type: 'string', description: 'A dataset id.' }, versionId: { type: 'string', description: 'hint' } } },
        );
        expect(merged).toEqual({
            type: 'object',
            properties: { datasetId: { type: 'string', description: 'A dataset id.' }, versionId: { type: 'string', description: 'own' } },
            required: ['datasetId'],
            additionalProperties: false,
        });
    });

    it('gives an object schema even when the exact one has no properties', () => {
        expect(mergeToolSchema({ type: 'object' }, { type: 'object', properties: {} })).toEqual({ type: 'object', properties: {} });
    });
});
