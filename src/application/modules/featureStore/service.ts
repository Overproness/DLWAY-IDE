// Feature Store (Feast) — JobSpec builders for `feast apply/materialize/
// init` (driven through the shared module job runner — `feast` is already
// allowlisted in module_jobs.rs), registry -> relationship-graph layout,
// a retrieve-snippet generator (real Feast SDK code, run via `python`
// through the same job runner — there's no stable one-shot CLI for
// get_online_features/get_historical_features across Feast versions), and
// canned definition-file snippets for the Definitions view.

import type { JobSpec } from '../../../domain/modules/jobs';
import type { FeastRegistry, RetrieveRequest } from '../../../domain/modules/featureStore';

// --- JobSpec builders --------------------------------------------------

export function buildInitJobSpec(root: string, repoName: string): Omit<JobSpec, 'module_id'> {
    return { label: `feast init ${repoName}`, program: 'feast', args: ['init', repoName], cwd: root };
}

export function buildApplyJobSpec(root: string, repoDir: string): Omit<JobSpec, 'module_id'> {
    return { label: 'feast apply', program: 'feast', args: ['apply'], cwd: repoDir || root };
}

export function buildMaterializeJobSpec(root: string, repoDir: string, start: string, end: string): Omit<JobSpec, 'module_id'> {
    return { label: `feast materialize ${start}..${end}`, program: 'feast', args: ['materialize', start, end], cwd: repoDir || root };
}

export function buildMaterializeIncrementalJobSpec(root: string, repoDir: string, end: string): Omit<JobSpec, 'module_id'> {
    return { label: `feast materialize-incremental ${end}`, program: 'feast', args: ['materialize-incremental', end], cwd: repoDir || root };
}

export function buildRetrieveJobSpec(pythonProgram: string, root: string, scriptPath: string): Omit<JobSpec, 'module_id'> {
    return { label: 'feast retrieve', program: pythonProgram, args: [scriptPath], cwd: root };
}

// --- registry -> relationship graph (entity <-> feature view <-> service) -

export interface FeastGraphNode {
    id: string;
    label: string;
    kind: 'entity' | 'view' | 'service';
    x: number;
    y: number;
}

export interface FeastGraphEdge {
    id: string;
    source: string;
    target: string;
}

export interface FeastGraphLayout {
    nodes: FeastGraphNode[];
    edges: FeastGraphEdge[];
}

const ROW_Y: Record<'entity' | 'view' | 'service', number> = { entity: 0, view: 140, service: 280 };
const COL_WIDTH = 220;

/** Both `featureViews[].entities` and `services[].featureViews` are
 * already resolved to semantic `name=` strings by the backend scanner
 * (not raw Python variable names), so matching here is a direct name
 * lookup — no heuristics needed. */
export function buildFeastGraph(registry: FeastRegistry): FeastGraphLayout {
    const nodes: FeastGraphNode[] = [];
    const edges: FeastGraphEdge[] = [];
    const entityId = (name: string) => `entity:${name}`;
    const viewId = (name: string) => `view:${name}`;
    const serviceId = (name: string) => `service:${name}`;

    const entityNames = new Set(registry.entities.map((e) => e.name));
    const viewNames = new Set(registry.featureViews.map((v) => v.name));

    registry.entities.forEach((e, i) => nodes.push({ id: entityId(e.name), label: e.name, kind: 'entity', x: i * COL_WIDTH, y: ROW_Y.entity }));

    registry.featureViews.forEach((v, i) => {
        nodes.push({ id: viewId(v.name), label: v.name, kind: 'view', x: i * COL_WIDTH, y: ROW_Y.view });
        for (const entityName of v.entities) {
            if (!entityNames.has(entityName)) continue;
            edges.push({ id: `e-${entityName}-${v.name}`, source: entityId(entityName), target: viewId(v.name) });
        }
    });

    registry.services.forEach((s, i) => {
        nodes.push({ id: serviceId(s.name), label: s.name, kind: 'service', x: i * COL_WIDTH, y: ROW_Y.service });
        for (const viewName of s.featureViews) {
            if (!viewNames.has(viewName)) continue;
            edges.push({ id: `e-${viewName}-${s.name}`, source: viewId(viewName), target: serviceId(s.name) });
        }
    });

    return { nodes, edges };
}

// --- retrieve snippet (real Feast SDK code, run via python) -------------

/** Generates a small script calling the real Feast SDK
 * (`get_online_features`/`get_historical_features`) and printing the
 * result as JSON — there's no stable one-shot Feast CLI command for this
 * across versions, so a generated script run via the already-allowlisted
 * `python` program is the honest path (matching this app's established
 * "generate real code, run it through the job runner" pattern from plans
 * 24/27). */
export function generateRetrieveSnippet(repoPath: string, request: RetrieveRequest): string {
    const entitiesLiteral = JSON.stringify(request.entities, null, 4);
    const featuresLiteral = JSON.stringify(request.features, null, 4);

    if (request.mode === 'online') {
        return `import json
from feast import FeatureStore

store = FeatureStore(repo_path=${JSON.stringify(repoPath)})
entities = ${entitiesLiteral}
entity_rows = [dict(zip(entities.keys(), values)) for values in zip(*entities.values())]
result = store.get_online_features(features=${featuresLiteral}, entity_rows=entity_rows).to_dict()
print(json.dumps(result))
`;
    }

    return `import pandas as pd
from feast import FeatureStore

store = FeatureStore(repo_path=${JSON.stringify(repoPath)})
entities = ${entitiesLiteral}
entity_df = pd.DataFrame(entities)
if "event_timestamp" not in entity_df.columns:
    entity_df["event_timestamp"] = pd.Timestamp.utcnow()
result = store.get_historical_features(entity_df=entity_df, features=${featuresLiteral}).to_df()
print(result.to_json(orient="records"))
`;
}

// --- Feast code snippets (Definitions view "+ snippet" inserts) ---------

export const FEAST_SNIPPETS: Record<'entity' | 'featureView' | 'field', string> = {
    entity: `
new_entity = Entity(name="new_entity", join_keys=["new_entity_id"])
`,
    featureView: `
new_feature_view = FeatureView(
    name="new_feature_view",
    entities=[new_entity],
    ttl=timedelta(days=1),
    schema=[
        Field(name="example_feature", dtype=Float32),
    ],
    online=True,
    source=new_source,
)
`,
    field: `Field(name="example_feature", dtype=Float32),`,
};
