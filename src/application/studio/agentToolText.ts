// How two of the Studio's agent tools read to a model (studioAgentTools.ts). The inventory is a list of assets whose
// JSON is mostly ids linking them; as lines grouped by kind it is a third of the size and plain to read, which matters
// for local models with small windows. A dataset version's id given as a dataset (models mix them up) is read as that
// version of its dataset.

export interface InventoryAsset {
    id: string;
    name: string;
    type: string;
    module?: string;
    status?: string;
    inputs?: string[];
    currentVersionId?: string;
}

const KINDS: [string, string][] = [
    ['dataSource', 'Datasets'],
    ['datasetVersion', 'Dataset versions'],
    ['prepFlow', 'PrepFlow flows'],
    ['modelGraph', 'Model Builder designs'],
    ['trainingRun', 'Training runs'],
    ['modelArtifact', 'Trained models'],
];

/** The inventory's assets, when `outputs` is an inventory. */
export function inventoryAssets(outputs: unknown): InventoryAsset[] | null {
    const assets = (outputs as { assets?: unknown } | null)?.assets;
    return Array.isArray(assets) ? (assets as InventoryAsset[]) : null;
}

/** The inventory as lines grouped by kind: name, id, and what links it (a version's dataset, a dataset's current version). */
export function inventoryText(assets: InventoryAsset[]): string {
    const byId = new Map(assets.map((a) => [a.id, a]));
    const known = new Set(KINDS.map(([type]) => type));
    const others = [...new Set(assets.map((a) => a.type).filter((t) => !known.has(t)))].map((t): [string, string] => [t, t]);
    const lines: string[] = [];
    for (const [type, title] of [...KINDS, ...others]) {
        const group = assets.filter((a) => a.type === type);
        if (!group.length) continue;
        lines.push(`${title} (${group.length}):`);
        for (const a of group) {
            const notes: string[] = [`id ${a.id}`];
            if (type === 'dataSource' && a.currentVersionId) notes.push(`current version ${a.currentVersionId}`);
            if (type === 'datasetVersion' && a.inputs?.[0]) notes.push(`a version of ${byId.get(a.inputs[0])?.name ?? 'a dataset'} (${a.inputs[0]})`);
            if (type !== 'dataSource' && type !== 'datasetVersion' && a.inputs?.length) {
                notes.push(`from ${a.inputs.map((id) => byId.get(id)?.name ?? id).join(', ')}`);
            }
            if (a.status && a.status !== 'ready') notes.push(a.status);
            lines.push(`- ${a.name} (${notes.join('; ')})`);
        }
    }
    return lines.join('\n');
}

/** data.profile's input as the Studio takes it: a dataset given by its name (the tool's description allows that; the
 *  Studio wants an id) read as the first dataset of that name in the inventory (the newest), a version id given as the
 *  dataset read as that version of its dataset, and a versionId that is not a version's id ("latest", "1") left out
 *  (the latest ready version is profiled then). */
export function profileInput(input: Record<string, unknown>, assets: InventoryAsset[]): Record<string, unknown> {
    const next = { ...input };
    const sources = assets.filter((a) => a.type === 'dataSource');
    if (typeof next.datasetId === 'string' && !sources.some((a) => a.id === next.datasetId)) {
        const wanted = next.datasetId.trim().toLowerCase();
        const named = sources.find((a) => a.name.toLowerCase() === wanted);
        if (named) next.datasetId = named.id;
    }
    const versions = new Map(assets.filter((a) => a.type === 'datasetVersion').map((a) => [a.id, a]));
    const asVersion = typeof next.datasetId === 'string' ? versions.get(next.datasetId) : undefined;
    if (asVersion?.inputs?.[0]) {
        next.datasetId = asVersion.inputs[0];
        next.versionId = asVersion.id;
    }
    if (next.versionId !== undefined && !(typeof next.versionId === 'string' && versions.has(next.versionId))) delete next.versionId;
    return next;
}
