import { describe, it, expect } from 'vitest';
import {
    buildInitJobSpec,
    buildApplyJobSpec,
    buildMaterializeJobSpec,
    buildMaterializeIncrementalJobSpec,
    buildRetrieveJobSpec,
    buildFeastGraph,
    generateRetrieveSnippet,
    FEAST_SNIPPETS,
} from '../service';
import type { FeastRegistry, RetrieveRequest } from '../../../../domain/modules/featureStore';

describe('JobSpec builders', () => {
    it('builds feast init with the repo name', () => {
        const spec = buildInitJobSpec('/root', 'my_repo');
        expect(spec).toEqual({ label: 'feast init my_repo', program: 'feast', args: ['init', 'my_repo'], cwd: '/root' });
    });

    it('builds feast apply scoped to the repo dir', () => {
        const spec = buildApplyJobSpec('/root', '/root/feature_repo');
        expect(spec.args).toEqual(['apply']);
        expect(spec.cwd).toBe('/root/feature_repo');
    });

    it('falls back to root when no repo dir is known', () => {
        expect(buildApplyJobSpec('/root', '').cwd).toBe('/root');
    });

    it('builds feast materialize with a date range', () => {
        const spec = buildMaterializeJobSpec('/root', '/root/fr', '2024-01-01', '2024-02-01');
        expect(spec.args).toEqual(['materialize', '2024-01-01', '2024-02-01']);
    });

    it('builds feast materialize-incremental with an end date', () => {
        const spec = buildMaterializeIncrementalJobSpec('/root', '/root/fr', '2024-02-01');
        expect(spec.args).toEqual(['materialize-incremental', '2024-02-01']);
    });

    it('builds a retrieve job using the detected python program', () => {
        const spec = buildRetrieveJobSpec('python3', '/root', '/root/.dlway/modules/feature-store/retrieve.py');
        expect(spec.program).toBe('python3');
        expect(spec.args).toEqual(['/root/.dlway/modules/feature-store/retrieve.py']);
    });
});

function registry(overrides: Partial<FeastRegistry> = {}): FeastRegistry {
    return { entities: [], featureViews: [], services: [], sources: [], ...overrides };
}

describe('buildFeastGraph', () => {
    it('places entities, views, and services in three rows', () => {
        const reg = registry({
            entities: [{ name: 'driver', joinKey: 'driver_id' }],
            featureViews: [{ name: 'driver_hourly_stats', entities: ['driver'], features: [], online: true }],
            services: [{ name: 'driver_activity_v1', featureViews: ['driver_hourly_stats'] }],
        });
        const graph = buildFeastGraph(reg);
        const byId = new Map(graph.nodes.map((n) => [n.id, n]));
        expect(byId.get('entity:driver')!.y).toBeLessThan(byId.get('view:driver_hourly_stats')!.y);
        expect(byId.get('view:driver_hourly_stats')!.y).toBeLessThan(byId.get('service:driver_activity_v1')!.y);
    });

    it('links entity -> view and view -> service edges by resolved name', () => {
        const reg = registry({
            entities: [{ name: 'driver', joinKey: 'driver_id' }],
            featureViews: [{ name: 'driver_hourly_stats', entities: ['driver'], features: [], online: true }],
            services: [{ name: 'driver_activity_v1', featureViews: ['driver_hourly_stats'] }],
        });
        const graph = buildFeastGraph(reg);
        expect(graph.edges).toContainEqual(expect.objectContaining({ source: 'entity:driver', target: 'view:driver_hourly_stats' }));
        expect(graph.edges).toContainEqual(expect.objectContaining({ source: 'view:driver_hourly_stats', target: 'service:driver_activity_v1' }));
    });

    it('drops an edge whose referenced entity/view is not in the registry (no dangling edges)', () => {
        const reg = registry({
            featureViews: [{ name: 'orphan_view', entities: ['missing_entity'], features: [], online: true }],
        });
        const graph = buildFeastGraph(reg);
        expect(graph.edges).toEqual([]);
    });

    it('handles an empty registry', () => {
        expect(buildFeastGraph(registry())).toEqual({ nodes: [], edges: [] });
    });
});

describe('generateRetrieveSnippet', () => {
    const onlineReq: RetrieveRequest = { mode: 'online', entities: { driver_id: [1001, 1002] }, features: ['driver_hourly_stats:conv_rate'] };
    const historicalReq: RetrieveRequest = { mode: 'historical', entities: { driver_id: [1001] }, features: ['driver_hourly_stats:conv_rate'] };

    it('generates a get_online_features script with the repo path and entities', () => {
        const code = generateRetrieveSnippet('/root/feature_repo', onlineReq);
        expect(code).toContain('FeatureStore(repo_path="/root/feature_repo")');
        expect(code).toContain('get_online_features');
        expect(code).toContain('"driver_id"');
        expect(code).toContain('1001');
    });

    it('generates a get_historical_features script using pandas for historical mode', () => {
        const code = generateRetrieveSnippet('/root/feature_repo', historicalReq);
        expect(code).toContain('get_historical_features');
        expect(code).toContain('import pandas as pd');
        expect(code).toContain('event_timestamp');
    });

    it('embeds the requested feature references', () => {
        const code = generateRetrieveSnippet('/root/feature_repo', onlineReq);
        expect(code).toContain('driver_hourly_stats:conv_rate');
    });
});

describe('FEAST_SNIPPETS', () => {
    it('provides Entity, FeatureView, and Field boilerplate', () => {
        expect(FEAST_SNIPPETS.entity).toContain('Entity(');
        expect(FEAST_SNIPPETS.featureView).toContain('FeatureView(');
        expect(FEAST_SNIPPETS.field).toContain('Field(');
    });
});
