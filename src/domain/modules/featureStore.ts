// Feature Store (Feast) domain types — see catalog/plans/28-feature-store.md.
// camelCase fields to match the Rust structs' `#[serde(rename_all =
// "camelCase")]` (same convention as the other Track E ai-ml modules).
//
// The registry reader (`registry()`) is a native fallback ONLY in this
// version — it never shells out to `feast registry-dump` (that JSON
// schema isn't stable/verifiable enough across Feast versions to
// normalize with confidence here). `apply`/`materialize`/`retrieve` all
// run through the shared module job runner instead.

export interface FeastStatus {
    installed: boolean;
    version?: string;
    repoPath?: string;
}

export interface FeastFeature {
    name: string;
    dtype: string;
}

export interface FeatureView {
    name: string;
    entities: string[];
    features: FeastFeature[];
    ttl?: string;
    source?: string;
    online: boolean;
}

export interface FeastEntity {
    name: string;
    valueType?: string;
    joinKey?: string;
}

export interface FeatureService {
    name: string;
    featureViews: string[];
}

export interface DataSource {
    name: string;
    kind: string;
}

export interface FeastRegistry {
    project?: string;
    entities: FeastEntity[];
    featureViews: FeatureView[];
    services: FeatureService[];
    sources: DataSource[];
}

export interface RetrieveRequest {
    mode: 'historical' | 'online';
    entities: Record<string, Array<string | number>>;
    features: string[];
}

export interface IFeatureStoreRepository {
    detect(root: string): Promise<FeastStatus>;
    registry(root: string): Promise<FeastRegistry>;
    listDefinitionFiles(root: string): Promise<string[]>;
    readDefinitionFile(root: string, relPath: string): Promise<string>;
    writeDefinitionFile(root: string, relPath: string, content: string): Promise<void>;
    writeSnippet(root: string, name: string, code: string): Promise<string>;
}
