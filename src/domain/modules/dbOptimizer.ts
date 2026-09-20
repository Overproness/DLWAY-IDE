// Database Query Optimizer domain types — mirror db_optimizer.rs's wire
// format. MySQL is intentionally not implemented in this build (a real,
// verified dependency conflict between sqlx-mysql's auth driver and this
// workspace's pinned `rand` version) — "mysql" is still a legal `engine`
// value so the wire format doesn't need to change if that's ever lifted,
// but every backend call rejects it with a clear error.

export type DbEngine = 'postgres' | 'sqlite' | 'mysql';

export interface DbConn {
    id: string;
    engine: DbEngine;
    label: string;
    host?: string | null;
    port?: number | null;
    database?: string | null;
    user?: string | null;
    ssl: boolean;
    file?: string | null;
}

export interface SlowQuery {
    query_id: string;
    text: string;
    calls: number;
    mean_ms: number;
    total_ms: number;
    rows: number;
}

export interface SlowQueriesResult {
    available: boolean;
    queries: SlowQuery[];
    hint?: string | null;
}

export interface PlanCost {
    startup: number;
    total: number;
}

export interface PlanNode {
    id: string;
    node_type: string;
    relation?: string | null;
    cost: PlanCost;
    rows: number;
    actual_ms?: number | null;
    actual_rows?: number | null;
    loops?: number | null;
    extra: Record<string, unknown>;
    children: PlanNode[];
    warnings: string[];
}

export interface ExplainResult {
    plan: PlanNode;
    raw: string;
}

export interface IndexRec {
    severity: 'high' | 'medium' | 'low';
    rationale: string;
    ddl: string;
    table: string;
}

export interface SchemaColumn {
    name: string;
    type: string;
    nullable: boolean;
}

export interface SchemaIndex {
    name: string;
    columns: string[];
    unique: boolean;
    scans?: number | null;
}

export interface SchemaTable {
    name: string;
    schema: string;
    columns: SchemaColumn[];
    indexes: SchemaIndex[];
    approx_rows?: number | null;
    size_bytes?: number | null;
}

export interface DbTestResult {
    ok: boolean;
    server_version?: string | null;
    slow_source?: string | null;
    error?: string | null;
}

export interface IDbOptimizerRepository {
    connList(): Promise<DbConn[]>;
    connSave(conn: DbConn, password?: string): Promise<DbConn>;
    connDelete(id: string): Promise<void>;
    test(profile: DbConn, password?: string): Promise<DbTestResult>;
    slowQueries(connId: string, root: string, limit: number): Promise<SlowQueriesResult>;
    explain(connId: string, sql: string, analyze: boolean): Promise<ExplainResult>;
    recommendations(connId: string, sql: string): Promise<IndexRec[]>;
    schema(connId: string): Promise<SchemaTable[]>;
}
