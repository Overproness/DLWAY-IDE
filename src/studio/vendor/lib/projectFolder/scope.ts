// Which rows of the Studio's database belong to a project. Follows the web's own list of what a project owns
// (lib/storage/projectRecords.ts), which it uses to delete one. Used for the records a project folder carries: by
// this module (.dlway/records.json) and by the Desktop (.dlway/project.db).

export type Row = Record<string, unknown>;

export interface StoreReader {
    /** The store names that exist. */
    stores(): string[];
    keyPath(store: string): string | string[];
    getAll(store: string): Promise<Row[]>;
}

/** Stores whose rows name their project in a `projectId` field. */
const BY_FIELD = ['assets', 'datasets', 'versions', 'recipes', 'jobs', 'pipelineDefinitions', 'pipelineRevisions', 'pipelineRuns', 'agentSessions', 'agentRuns', 'researchSessions', 'researchDocuments', 'researchExtractions', 'researchSpecRevisions', 'researchTasks', 'researchGenerations'];
/** Stores whose key starts with the project id. */
const BY_KEY = ['blobs', 'assetSnapshots'];
/** Stores found through a parent row of the project: [store, field that names the parent, parent store, parent field]. */
const BY_PARENT: Array<[store: string, field: string, parent: string, parentField: string]> = [
    ['profiles', 'versionId', 'versions', 'id'],
    ['trees', 'treeId', 'versions', 'treeId'],
    ['nodeRuns', 'runId', 'pipelineRuns', 'id'],
    ['nodeAttempts', 'runId', 'pipelineRuns', 'id'],
    ['runEvents', 'runId', 'pipelineRuns', 'id'],
    ['agentPlans', 'id', 'agentRuns', 'id'],
    ['agentApprovals', 'id', 'agentRuns', 'id'],
    ['agentSteps', 'runId', 'agentRuns', 'id'],
    ['agentEvents', 'runId', 'agentRuns', 'id'],
];

export const PROJECT_STORES: readonly string[] = ['projects', ...BY_FIELD, ...BY_KEY, ...BY_PARENT.map(([store]) => store), 'kv'];

/** Never written into a project folder, whatever the project field says. */
const SECRET = /token|secret|passw|credential|api[-_]?key|private[-_]?key/i;
/** The key-value rows that are part of a project. Anything else (settings, sign-ins, migrations) stays in the app. */
const KV_PREFIXES = ['datasetSource:', 'integrity:', 'research:editor:', 'research:pages:', 'research:verifications:', 'activityLog:', 'notifications:', 'dlway:shelf:'];

export function kvBelongs(row: Row, projectId: string): boolean {
    const key = row.key;
    if (typeof key !== 'string' || SECRET.test(key) || !KV_PREFIXES.some((prefix) => key.startsWith(prefix))) return false;
    return row.projectId === projectId || key.includes(`:${projectId}:`) || key.endsWith(`:${projectId}`);
}

export function keyOf(row: Row, keyPath: string | string[]): unknown {
    return Array.isArray(keyPath) ? keyPath.map((part) => row[part]) : row[keyPath];
}

/** The rows of each wanted store that belong to the project. Parents are read when a child store needs them. */
export async function projectRows(reader: StoreReader, projectId: string, wanted: Iterable<string> = PROJECT_STORES): Promise<Map<string, Row[]>> {
    const present = new Set(reader.stores());
    const want = new Set([...wanted].filter((store) => present.has(store) && PROJECT_STORES.includes(store)));
    const cache = new Map<string, Promise<Row[]>>();
    const owned = (store: string): Promise<Row[]> => {
        let rows = cache.get(store);
        if (!rows) {
            rows = read(store);
            cache.set(store, rows);
        }
        return rows;
    };
    const read = async (store: string): Promise<Row[]> => {
        if (!present.has(store)) return [];
        const all = await reader.getAll(store);
        if (store === 'projects') return all.filter((row) => row.id === projectId);
        if (store === 'kv') return all.filter((row) => kvBelongs(row, projectId));
        if (BY_FIELD.includes(store)) return all.filter((row) => row.projectId === projectId);
        if (BY_KEY.includes(store)) return all.filter((row) => (keyOf(row, reader.keyPath(store)) as unknown[])[0] === projectId);
        const link = BY_PARENT.find(([name]) => name === store);
        if (!link) return [];
        const [, field, parent, parentField] = link;
        const parents = new Set<unknown>((await owned(parent)).map((row) => row[parentField]).filter((value) => value !== undefined && value !== null));
        return all.filter((row) => parents.has(row[field]));
    };
    const out = new Map<string, Row[]>();
    for (const store of want) out.set(store, await owned(store));
    return out;
}

/** The stores to read again after `store` changed: its children depend on which parents the project has. */
export function affectedStores(store: string): string[] {
    return [store, ...BY_PARENT.filter(([, , parent]) => parent === store).map(([child]) => child)];
}
