import { describe, it, expect } from 'vitest';
import { buildSkeleton, toCurl, problemsToMarkers, methodColor, groupOperationsByTag } from '../service';
import type { SchemaNode, OpenApiModel } from '../../../../domain/modules/apiDocs';

describe('buildSkeleton', () => {
    it('builds a plain object from an object schema', () => {
        const node: SchemaNode = {
            kind: 'object',
            properties: [
                ['id', { kind: 'primitive', type_name: 'integer' }],
                ['name', { kind: 'primitive', type_name: 'string' }],
            ],
            required: ['id'],
        };
        expect(buildSkeleton(node, {})).toEqual({ id: 0, name: '' });
    });

    it('builds an array skeleton from array items', () => {
        const node: SchemaNode = { kind: 'array', items: { kind: 'primitive', type_name: 'string' } };
        expect(buildSkeleton(node, {})).toEqual(['']);
    });

    it('resolves a $ref against the schemas map', () => {
        const schemas: Record<string, SchemaNode> = {
            Pet: { kind: 'object', properties: [['id', { kind: 'primitive', type_name: 'integer' }]], required: [] },
        };
        const node: SchemaNode = { kind: 'ref', name: 'Pet', cyclic: false };
        expect(buildSkeleton(node, schemas)).toEqual({ id: 0 });
    });

    it('does not infinite-loop on a cyclic ref', () => {
        const schemas: Record<string, SchemaNode> = {
            Node: {
                kind: 'object',
                properties: [['child', { kind: 'ref', name: 'Node', cyclic: true }]],
                required: [],
            },
        };
        const node: SchemaNode = { kind: 'ref', name: 'Node', cyclic: false };
        // Should terminate and return something (an empty object at the cycle point).
        const result = buildSkeleton(node, schemas) as Record<string, unknown>;
        expect(result.child).toEqual({});
    });

    it('returns null for an unknown schema', () => {
        expect(buildSkeleton({ kind: 'unknown' }, {})).toBeNull();
    });

    it('picks the first variant for oneOf', () => {
        const node: SchemaNode = {
            kind: 'one_of',
            variants: [{ kind: 'primitive', type_name: 'string' }, { kind: 'primitive', type_name: 'integer' }],
        };
        expect(buildSkeleton(node, {})).toBe('');
    });
});

describe('toCurl', () => {
    it('formats a GET request with headers across continuation lines', () => {
        const curl = toCurl({ method: 'get', url: 'https://api.example.com/pets', headers: [['Accept', 'application/json']], allow_invalid_certs: false });
        expect(curl).toContain('curl -X GET');
        expect(curl).toContain("'https://api.example.com/pets'");
        expect(curl).toContain("-H 'Accept: application/json'");
        expect(curl).toContain(' \\\n'); // line-continuation between flags
    });

    it('escapes single quotes in the body', () => {
        const curl = toCurl({ method: 'post', url: 'https://x', headers: [], body: "it's a test", allow_invalid_certs: false });
        expect(curl).toContain("-d 'it'\\''s a test'");
    });
});

describe('problemsToMarkers', () => {
    it('maps line numbers, defaulting to line 1 when absent', () => {
        const markers = problemsToMarkers([
            { rule: 'x', severity: 'error', message: 'bad', line: 5 },
            { rule: 'y', severity: 'info', message: 'note', line: null },
        ]);
        expect(markers[0].startLineNumber).toBe(5);
        expect(markers[1].startLineNumber).toBe(1);
    });
});

describe('methodColor', () => {
    it('returns a distinct color per method and a fallback for unknown methods', () => {
        expect(methodColor('GET')).not.toBe(methodColor('POST'));
        expect(methodColor('delete')).toBe(methodColor('DELETE'));
        expect(methodColor('trace')).toBe('var(--color-text-muted)');
    });
});

describe('groupOperationsByTag', () => {
    it('groups and sorts by tag name', () => {
        const model: Partial<OpenApiModel> = {
            operations: [
                { id: '1', method: 'get', path: '/b', tag: 'zeta', deprecated: false, parameters: [], has_request_body: false, responses: [], line: 1 },
                { id: '2', method: 'get', path: '/a', tag: 'alpha', deprecated: false, parameters: [], has_request_body: false, responses: [], line: 1 },
            ],
        };
        const groups = groupOperationsByTag(model as OpenApiModel);
        expect(groups.map((g) => g.tag)).toEqual(['alpha', 'zeta']);
    });
});
