import { invoke, listen } from '../../tauri_bridge';
import type {
    BenchDoneEvent,
    BenchProgressEvent,
    BenchResult,
    CacheConn,
    CacheStatsSampleEvent,
    ICachingTesterRepository,
    ScanPage,
    TestResult,
    ValueResult,
    Workload,
} from '../../domain/modules/cachingTester';

export const cachingTesterRepository: ICachingTesterRepository = {
    connList() {
        return invoke<CacheConn[]>('cache_conn_list', {});
    },
    connSave(conn: CacheConn, password?: string) {
        return invoke<CacheConn>('cache_conn_save', { conn, password });
    },
    connDelete(id: string) {
        return invoke<void>('cache_conn_delete', { id });
    },
    test(profile: CacheConn, password?: string) {
        return invoke<TestResult>('cache_test', { profile, password });
    },
    connect(connId: string) {
        return invoke<void>('cache_connect', { connId });
    },
    disconnect(connId: string) {
        return invoke<void>('cache_disconnect', { connId });
    },
    sampleStart(connId: string, intervalMs: number) {
        return invoke<void>('cache_sample_start', { connId, intervalMs });
    },
    sampleStop(connId: string) {
        return invoke<void>('cache_sample_stop', { connId });
    },
    scan(connId: string, pattern: string, cursor: number, count: number) {
        return invoke<ScanPage>('cache_scan', { connId, pattern, cursor, count });
    },
    getValue(connId: string, key: string) {
        return invoke<ValueResult>('cache_get_value', { connId, key });
    },
    delete(connId: string, key: string) {
        return invoke<void>('cache_del', { connId, key });
    },
    bench(connId: string, root: string, workload: Workload) {
        return invoke<void>('cache_bench', { connId, root, workload });
    },
    benchHistory(root: string) {
        return invoke<BenchResult[]>('cache_bench_history', { root });
    },
    raw(connId: string, argv: string[]) {
        return invoke<string>('cache_raw', { connId, argv });
    },
    async onStatsSample(handler: (event: CacheStatsSampleEvent) => void): Promise<() => void> {
        return listen<CacheStatsSampleEvent>('cache-stats-sample', (e) => handler(e.payload));
    },
    async onBenchProgress(handler: (event: BenchProgressEvent) => void): Promise<() => void> {
        return listen<BenchProgressEvent>('cache-bench-progress', (e) => handler(e.payload));
    },
    async onBenchDone(handler: (event: BenchDoneEvent) => void): Promise<() => void> {
        return listen<BenchDoneEvent>('cache-bench-done', (e) => handler(e.payload));
    },
};
