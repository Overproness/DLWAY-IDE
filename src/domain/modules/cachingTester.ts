// Caching Strategy Tester domain types — mirror caching_tester.rs's wire format.

export type CacheKind = 'redis' | 'memcached';

export interface CacheConn {
    id: string;
    kind: CacheKind;
    label: string;
    host: string;
    port: number;
    db?: number | null;
    tls: boolean;
    accept_invalid_certs: boolean;
    username?: string | null;
    allow_writes: boolean;
}

export interface CacheStats {
    hits: number;
    misses: number;
    hit_ratio: number;
    ops_per_sec: number;
    mem_used: number;
    mem_peak: number;
    fragmentation: number | null;
    evicted: number;
    expired: number;
    clients: number;
    at: string;
}

export interface KeyInfo {
    key: string;
    type: string;
    ttl: number;
    size?: number | null;
    idle?: number | null;
}

export interface SlabStat {
    slab_id: number;
    chunk_size: number;
    used_chunks: number;
    total_chunks: number;
}

export type ScanPage = { kind: 'redis'; keys: KeyInfo[]; next_cursor: number } | { kind: 'memcached'; slabs: SlabStat[] };

export interface ValueResult {
    type: string;
    value: unknown;
    truncated: boolean;
}

export interface TestResult {
    ok: boolean;
    latency_ms: number;
    server_version?: string | null;
    error?: string | null;
}

export interface Workload {
    keys: number;
    value_bytes: number;
    read_pct: number;
    ttl_secs: number;
    concurrency: number;
    duration_secs: number;
    hot_key_pct?: number | null;
}

export interface BenchResult {
    hit_ratio: number;
    ops_per_sec: number;
    p50: number;
    p95: number;
    p99: number;
    evictions: number;
    started_at: string;
    workload: Workload;
}

export interface CacheStatsSampleEvent {
    conn_id: string;
    stats?: CacheStats;
    error?: string;
}

export interface BenchProgressEvent {
    conn_id: string;
    done_secs: number;
    total_secs: number;
    ops_so_far: number;
}

export interface BenchDoneEvent {
    conn_id: string;
    result?: BenchResult;
    error?: string;
}

export interface ICachingTesterRepository {
    connList(): Promise<CacheConn[]>;
    connSave(conn: CacheConn, password?: string): Promise<CacheConn>;
    connDelete(id: string): Promise<void>;
    test(profile: CacheConn, password?: string): Promise<TestResult>;
    connect(connId: string): Promise<void>;
    disconnect(connId: string): Promise<void>;
    sampleStart(connId: string, intervalMs: number): Promise<void>;
    sampleStop(connId: string): Promise<void>;
    scan(connId: string, pattern: string, cursor: number, count: number): Promise<ScanPage>;
    getValue(connId: string, key: string): Promise<ValueResult>;
    delete(connId: string, key: string): Promise<void>;
    bench(connId: string, root: string, workload: Workload): Promise<void>;
    benchHistory(root: string): Promise<BenchResult[]>;
    raw(connId: string, argv: string[]): Promise<string>;
    onStatsSample(handler: (event: CacheStatsSampleEvent) => void): Promise<() => void>;
    onBenchProgress(handler: (event: BenchProgressEvent) => void): Promise<() => void>;
    onBenchDone(handler: (event: BenchDoneEvent) => void): Promise<() => void>;
}
