// Pure API Docs helpers: JSON skeleton generation from a SchemaNode
// (request-body seeding), curl formatting, lint→editor-marker mapping, and
// HTTP method badge colors.

import type { LintProblem, OpenApiModel, SchemaNode, TryRequestPayload } from '../../../domain/modules/apiDocs';

function primitiveDefault(typeName: string): unknown {
    switch (typeName) {
        case 'integer':
        case 'number':
            return 0;
        case 'boolean':
            return false;
        case 'array':
            return [];
        default:
            return '';
    }
}

/** Builds a JSON example value from a schema, resolving $refs against `schemas`. Cycle-safe. */
export function buildSkeleton(node: SchemaNode, schemas: Record<string, SchemaNode>, visited: Set<string> = new Set()): unknown {
    switch (node.kind) {
        case 'object': {
            const obj: Record<string, unknown> = {};
            for (const [key, value] of node.properties) {
                obj[key] = buildSkeleton(value, schemas, visited);
            }
            return obj;
        }
        case 'array':
            return [buildSkeleton(node.items, schemas, visited)];
        case 'primitive':
            return primitiveDefault(node.type_name);
        case 'ref': {
            if (visited.has(node.name)) return {};
            const target = schemas[node.name];
            if (!target) return {};
            visited.add(node.name);
            const result = buildSkeleton(target, schemas, visited);
            visited.delete(node.name);
            return result;
        }
        case 'one_of':
            return node.variants[0] ? buildSkeleton(node.variants[0], schemas, visited) : null;
        case 'unknown':
        default:
            return null;
    }
}

export function toCurl(req: TryRequestPayload): string {
    const parts = [`curl -X ${req.method.toUpperCase()}`, `'${req.url}'`];
    for (const [k, v] of req.headers) {
        parts.push(`-H '${k}: ${v.replace(/'/g, "'\\''")}'`);
    }
    if (req.body) {
        parts.push(`-d '${req.body.replace(/'/g, "'\\''")}'`);
    }
    return parts.join(' \\\n  ');
}

export interface EditorMarker {
    severity: 'error' | 'warning' | 'info';
    message: string;
    startLineNumber: number;
    endLineNumber: number;
    startColumn: number;
    endColumn: number;
}

export function problemsToMarkers(problems: LintProblem[]): EditorMarker[] {
    return problems.map((p) => ({
        severity: p.severity,
        message: p.message,
        startLineNumber: p.line ?? 1,
        endLineNumber: p.line ?? 1,
        startColumn: 1,
        endColumn: 1000,
    }));
}

const METHOD_COLORS: Record<string, string> = {
    get: 'var(--color-accent-green)',
    post: 'var(--color-accent-blue)',
    put: 'var(--color-accent-yellow)',
    patch: 'var(--color-accent-blue)',
    delete: 'var(--color-accent-red)',
};

export function methodColor(method: string): string {
    return METHOD_COLORS[method.toLowerCase()] ?? 'var(--color-text-muted)';
}

/** Groups operations by tag, sorted, for the spec navigator. */
export function groupOperationsByTag(model: OpenApiModel): Array<{ tag: string; operations: OpenApiModel['operations'] }> {
    const byTag = new Map<string, OpenApiModel['operations']>();
    for (const op of model.operations) {
        if (!byTag.has(op.tag)) byTag.set(op.tag, []);
        byTag.get(op.tag)!.push(op);
    }
    return [...byTag.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([tag, operations]) => ({ tag, operations }));
}
