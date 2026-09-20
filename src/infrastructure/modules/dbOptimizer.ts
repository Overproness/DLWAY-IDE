import { invoke } from '../../tauri_bridge';
import type { DbConn, DbTestResult, ExplainResult, IDbOptimizerRepository, IndexRec, SchemaTable, SlowQueriesResult } from '../../domain/modules/dbOptimizer';

export const dbOptimizerRepository: IDbOptimizerRepository = {
    connList() {
        return invoke<DbConn[]>('dbopt_conn_list', {});
    },
    connSave(conn: DbConn, password?: string) {
        return invoke<DbConn>('dbopt_conn_save', { conn, password });
    },
    connDelete(id: string) {
        return invoke<void>('dbopt_conn_delete', { id });
    },
    test(profile: DbConn, password?: string) {
        return invoke<DbTestResult>('dbopt_test', { profile, password });
    },
    slowQueries(connId: string, root: string, limit: number) {
        return invoke<SlowQueriesResult>('dbopt_slow_queries', { connId, root, limit });
    },
    explain(connId: string, sql: string, analyze: boolean) {
        return invoke<ExplainResult>('dbopt_explain', { connId, sql, analyze });
    },
    recommendations(connId: string, sql: string) {
        return invoke<IndexRec[]>('dbopt_recommendations', { connId, sql });
    },
    schema(connId: string) {
        return invoke<SchemaTable[]>('dbopt_schema', { connId });
    },
};
