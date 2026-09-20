import { describe, it, expect } from 'vitest';
import {
    buildInitJobSpec,
    buildAddJobSpec,
    buildPushJobSpec,
    buildPullJobSpec,
    buildFetchJobSpec,
    buildStatusJobSpec,
    buildDataStatusJobSpec,
    buildDagJobSpec,
    buildMetricsJobSpec,
    buildRemoteAddJobSpec,
    buildRemoteDefaultJobSpec,
    layoutDag,
    formatBytes,
} from '../service';
import type { DvcDag } from '../../../../domain/modules/dvc';

describe('JobSpec builders', () => {
    it('builds dvc init', () => {
        expect(buildInitJobSpec('/root')).toEqual({ label: 'dvc init', program: 'dvc', args: ['init'], cwd: '/root' });
    });

    it('builds dvc add with the given path', () => {
        const spec = buildAddJobSpec('/root', 'data/train.csv');
        expect(spec.program).toBe('dvc');
        expect(spec.args).toEqual(['add', 'data/train.csv']);
    });

    it('builds dvc push without a remote', () => {
        expect(buildPushJobSpec('/root').args).toEqual(['push']);
    });

    it('builds dvc push scoped to a remote', () => {
        expect(buildPushJobSpec('/root', 'backup').args).toEqual(['push', '-r', 'backup']);
    });

    it('builds dvc push scoped to a specific target path', () => {
        expect(buildPushJobSpec('/root', undefined, 'data/train.csv.dvc').args).toEqual(['push', 'data/train.csv.dvc']);
    });

    it('builds dvc pull and fetch analogously', () => {
        expect(buildPullJobSpec('/root', 'origin').args).toEqual(['pull', '-r', 'origin']);
        expect(buildFetchJobSpec('/root').args).toEqual(['fetch']);
    });

    it('builds status/data-status/dag/metrics with --json', () => {
        expect(buildStatusJobSpec('/root').args).toEqual(['status', '--json']);
        expect(buildDataStatusJobSpec('/root').args).toEqual(['data', 'status', '--json']);
        expect(buildDagJobSpec('/root').args).toEqual(['dag', '--json']);
        expect(buildMetricsJobSpec('/root').args).toEqual(['metrics', 'show', '--json']);
    });

    it('builds remote add with -d only when marked default', () => {
        expect(buildRemoteAddJobSpec('/root', 'origin', 's3://bucket', false).args).toEqual(['remote', 'add', 'origin', 's3://bucket']);
        expect(buildRemoteAddJobSpec('/root', 'origin', 's3://bucket', true).args).toEqual(['remote', 'add', '-d', 'origin', 's3://bucket']);
    });

    it('builds remote default', () => {
        expect(buildRemoteDefaultJobSpec('/root', 'backup').args).toEqual(['remote', 'default', 'backup']);
    });

    it('every builder sets cwd to root', () => {
        expect(buildInitJobSpec('/w').cwd).toBe('/w');
        expect(buildStatusJobSpec('/w').cwd).toBe('/w');
    });
});

describe('layoutDag', () => {
    it('places a linear chain in increasing columns', () => {
        const dag: DvcDag = { nodes: ['prepare', 'train', 'evaluate'], edges: [['prepare', 'train'], ['train', 'evaluate']] };
        const layout = layoutDag(dag);
        const byId = new Map(layout.nodes.map((n) => [n.id, n]));
        expect(byId.get('prepare')!.x).toBeLessThan(byId.get('train')!.x);
        expect(byId.get('train')!.x).toBeLessThan(byId.get('evaluate')!.x);
    });

    it('stacks parallel stages at the same column in different rows', () => {
        const dag: DvcDag = { nodes: ['prepare', 'a', 'b', 'join'], edges: [['prepare', 'a'], ['prepare', 'b'], ['a', 'join'], ['b', 'join']] };
        const layout = layoutDag(dag);
        const byId = new Map(layout.nodes.map((n) => [n.id, n]));
        expect(byId.get('a')!.x).toBe(byId.get('b')!.x);
        expect(byId.get('a')!.y).not.toBe(byId.get('b')!.y);
        expect(byId.get('join')!.x).toBeGreaterThan(byId.get('a')!.x);
    });

    it('uses the longest incoming path for a node with multiple predecessors', () => {
        // prepare -> mid -> join, and prepare -> join directly: join must
        // sit after mid's column, not right after prepare's.
        const dag: DvcDag = { nodes: ['prepare', 'mid', 'join'], edges: [['prepare', 'mid'], ['mid', 'join'], ['prepare', 'join']] };
        const layout = layoutDag(dag);
        const byId = new Map(layout.nodes.map((n) => [n.id, n]));
        expect(byId.get('join')!.x).toBeGreaterThan(byId.get('mid')!.x);
    });

    it('produces one edge entry per dag edge, dropping edges to unknown nodes', () => {
        const dag: DvcDag = { nodes: ['a', 'b'], edges: [['a', 'b'], ['a', 'ghost']] };
        const layout = layoutDag(dag);
        expect(layout.edges).toHaveLength(1);
        expect(layout.edges[0]).toMatchObject({ source: 'a', target: 'b' });
    });

    it('handles an empty dag', () => {
        expect(layoutDag({ nodes: [], edges: [] })).toEqual({ nodes: [], edges: [] });
    });
});

describe('formatBytes', () => {
    it('renders a dash for missing sizes', () => {
        expect(formatBytes(undefined)).toBe('—');
    });

    it('renders bytes below 1024 literally', () => {
        expect(formatBytes(512)).toBe('512 B');
    });

    it('renders KB/MB/GB with one decimal', () => {
        expect(formatBytes(2048)).toBe('2.0 KB');
        expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
        expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe('3.0 GB');
    });
});
