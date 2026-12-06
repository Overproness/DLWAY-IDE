// /api/studio/database/*: the Connections module on the desktop. PostgreSQL (and Redshift), MySQL (and MariaDB) and
// SQLite files: the connection is made by Rust (src-tauri/src/domain/studio/db.rs), read-only, with the password or
// connection string kept in the system keychain. Profiles (host, port, database, user; for SQLite the file's path)
// are kept in this app; the web keeps them on its server. SQLite is a desktop-only engine: a web server cannot open
// a file on the user's computer.
//
// Not in the desktop yet: MongoDB, SQL Server, Snowflake, BigQuery, REST and vector connections, writes, keyset
// paging and named query parameters. Each says so in a sentence when used.
import { invoke } from '@tauri-apps/api/core';
import { buildAggSql } from '@/lib/database/adapters/sql-shared';
import { rowsToArrowIPC } from '@/lib/database/arrow';
import { secrets } from '../platform/egress';
import { json, registerRoute } from './router';
import { SUPPORTED_ENGINES } from './databaseEngines';

const KEY = 'dlway.desktop.db.connections';
const SUPPORTED = new Set<string>(SUPPORTED_ENGINES);

interface Profile {
    id: string;
    name: string;
    engine: string;
    adminMode: boolean;
    writePolicy: { mode: string; tables: string[]; maxRows: number };
    config: Record<string, unknown>;
    schemaCache?: unknown;
    lastTestedAt: string | null;
    lastTestStatus: 'ok' | 'failed' | null;
    lastTestMessage: string | null;
    lastTestLatencyMs: number | null;
    createdAt: string;
    updatedAt: string;
}

const readProfiles = (): Profile[] => {
    try {
        return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Profile[];
    } catch {
        return [];
    }
};
const writeProfiles = (profiles: Profile[]) => localStorage.setItem(KEY, JSON.stringify(profiles));
const secretName = (id: string) => `dlway.studio.db.${id}`;
const message = (error: unknown) => (typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));

/** A connection string can carry a password, so it lives only in the keychain, never in the stored profile. */
function withoutConnectionString(config: Record<string, unknown> | undefined): { config: Record<string, unknown>; connectionString: string | null } {
    const { connectionString, ...rest } = config ?? {};
    return { config: rest, connectionString: typeof connectionString === 'string' && connectionString ? connectionString : null };
}

/** Profiles saved before 0.1.2 kept the connection string in the profile too: move it to the keychain, once. */
let scrubbed: Promise<void> | null = null;
const scrubStoredConnectionStrings = () =>
    (scrubbed ??= (async () => {
        for (const profile of readProfiles()) {
            const { connectionString } = withoutConnectionString(profile.config);
            if (connectionString && !(await secrets.has(secretName(profile.id)))) await secrets.set(secretName(profile.id), JSON.stringify({ connectionString }));
        }
        writeProfiles(readProfiles().map((p) => ({ ...p, config: withoutConnectionString(p.config).config })));
    })().catch(() => {
        scrubbed = null;
    }));

/** The profile as the page may see it: never a password. */
const publicProfile = (profile: Profile) => {
    const config = { ...profile.config };
    delete config.connectionString;
    return { ...profile, config };
};

interface RustResult {
    headers: string[];
    columns: { name: string; type: string }[];
    rows: unknown[][];
    truncated: boolean;
    elapsedMs: number;
}

/** What Rust needs to connect: the profile's settings and which engine they are for. */
const rustConfig = (profile: Profile) => ({ ...profile.config, engine: profile.engine });

const rust = (profile: Profile, sql: string, options: { limit?: number; offset?: number; timeoutMs?: number } = {}) =>
    invoke<RustResult>('db_query', { id: profile.id, config: rustConfig(profile), sql, limit: options.limit, offset: options.offset, timeoutMs: options.timeoutMs }).catch((error) => {
        throw new Error(message(error));
    });

/** A name as the engine quotes it: MySQL uses backticks, the others double quotes. */
const quote = (engine: string, name: string) => (engine === 'mysql' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`);
/** A text value as the engine reads it; MySQL also treats a backslash as an escape. */
const literal = (engine: string, value: string) => `'${(engine === 'mysql' ? value.replace(/\\/g, '\\\\') : value).replace(/'/g, "''")}'`;

interface TableRef {
    engine: string;
    kind: string;
    database?: string;
    schema?: string;
    name: string;
    displayName?: string;
}
const qualified = (engine: string, ref: TableRef) =>
    [ref.schema, ref.name]
        .filter((p): p is string => !!p)
        .map((p) => quote(engine, p))
        .join('.');

/** A cell as the Data Hub reads it: text or number. */
const cell = (value: unknown): string | number => (value === null || value === undefined ? '' : typeof value === 'number' || typeof value === 'string' ? value : typeof value === 'boolean' ? String(value) : JSON.stringify(value));

function rowsResult(result: RustResult, offset: number, rowCountEstimate: number | null = null) {
    const rows = result.rows.map((row) => row.map(cell));
    const records = rows.map((row) => Object.fromEntries(result.headers.map((header, i) => [header, row[i]])));
    return { headers: result.headers, rows, records, columns: result.columns, rowCountEstimate, nextOffset: result.truncated ? offset + rows.length : null, paging: null };
}

async function rowsResponse(result: RustResult, offset: number, format: string | null | undefined, rowCountEstimate: number | null = null): Promise<Response> {
    const body = rowsResult(result, offset, rowCountEstimate);
    if (format !== 'arrow') return json(body);
    const bytes = await rowsToArrowIPC({ ...body, columns: body.columns.map((c) => ({ name: c.name, type: c.type })) } as never);
    return new Response(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { headers: { 'Content-Type': 'application/vnd.apache.arrow.stream', 'X-DLWAY-Row-Count': String(body.rows.length) } });
}

interface TableEntry {
    ref: TableRef;
    columns: { name: string; type: string; nullable: boolean; ordinal: number }[];
    rowCountEstimate: number | null;
    primaryKey?: string[];
}

const schemaResult = (profile: Profile, database: string, bySchema: Map<string, TableEntry[]>) => ({
    engine: profile.engine,
    connectionId: profile.id,
    refreshedAt: Date.now(),
    schemas: [...bySchema].map(([name, tables]) => ({ name, database, tables })),
});

const loadSchema = (profile: Profile) => (profile.engine === 'mysql' ? loadMySqlSchema(profile) : profile.engine === 'sqlite' ? loadSqliteSchema(profile) : loadPostgresSchema(profile));

async function loadPostgresSchema(profile: Profile) {
    const system = `('pg_catalog','information_schema','pg_toast')`;
    const [tables, columns, keys, estimates] = await Promise.all([
        rust(profile, `SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema NOT IN ${system} AND table_schema NOT LIKE 'pg_temp%' ORDER BY 1, 2`, { limit: 20000 }),
        rust(profile, `SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position FROM information_schema.columns WHERE table_schema NOT IN ${system} ORDER BY table_schema, table_name, ordinal_position`, { limit: 100000 }),
        rust(
            profile,
            `SELECT tc.table_schema, tc.table_name, kcu.column_name, kcu.ordinal_position FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema AND tc.table_name = kcu.table_name WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema NOT IN ${system} ORDER BY 1, 2, 4`,
            { limit: 100000 },
        ),
        rust(profile, `SELECT n.nspname, c.relname, c.reltuples::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','v','m','p') AND n.nspname NOT IN ${system}`, { limit: 20000 }),
    ]);
    const database = String(profile.config.database ?? '');
    const bySchema = new Map<string, TableEntry[]>();
    for (const [schema, name, type] of tables.rows as string[][]) {
        const mine = columns.rows.filter((c) => c[0] === schema && c[1] === name);
        const primaryKey = keys.rows.filter((k) => k[0] === schema && k[1] === name).map((k) => String(k[2]));
        const estimate = estimates.rows.find((e) => e[0] === schema && e[1] === name)?.[2];
        const list = bySchema.get(schema) ?? [];
        list.push({
            ref: { engine: profile.engine, kind: type === 'VIEW' ? 'view' : 'table', database, schema, name, displayName: `${schema}.${name}` },
            columns: mine.map((c) => ({ name: String(c[2]), type: String(c[3]), nullable: c[4] === 'YES', ordinal: Number(c[5]) })),
            rowCountEstimate: typeof estimate === 'number' && estimate >= 0 ? estimate : null,
            ...(primaryKey.length ? { primaryKey } : {}),
        });
        bySchema.set(schema, list);
    }
    return schemaResult(profile, database, bySchema);
}

/** MySQL: every database the user can see but the server's own; a database is the table's schema, as on the web. */
async function loadMySqlSchema(profile: Profile) {
    const system = `('information_schema','mysql','performance_schema','sys')`;
    const [tables, columns, keys] = await Promise.all([
        rust(profile, `SELECT table_schema, table_name, table_type, table_rows FROM information_schema.tables WHERE table_schema NOT IN ${system} ORDER BY 1, 2`, { limit: 20000 }),
        rust(profile, `SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position FROM information_schema.columns WHERE table_schema NOT IN ${system} ORDER BY 1, 2, 6`, { limit: 100000 }),
        rust(profile, `SELECT table_schema, table_name, column_name, ordinal_position FROM information_schema.key_column_usage WHERE constraint_name = 'PRIMARY' AND table_schema NOT IN ${system} ORDER BY 1, 2, 4`, { limit: 100000 }),
    ]);
    const bySchema = new Map<string, TableEntry[]>();
    for (const [schema, name, type, rowsGuess] of tables.rows as [string, string, string, unknown][]) {
        const primaryKey = keys.rows.filter((k) => k[0] === schema && k[1] === name).map((k) => String(k[2]));
        const list = bySchema.get(schema) ?? [];
        list.push({
            ref: { engine: 'mysql', kind: String(type).toUpperCase().includes('VIEW') ? 'view' : 'table', database: schema, schema, name, displayName: `${schema}.${name}` },
            columns: columns.rows.filter((c) => c[0] === schema && c[1] === name).map((c) => ({ name: String(c[2]), type: String(c[3]), nullable: c[4] === 'YES', ordinal: Number(c[5]) })),
            rowCountEstimate: typeof rowsGuess === 'number' && rowsGuess > 0 ? rowsGuess : null,
            ...(primaryKey.length ? { primaryKey } : {}),
        });
        bySchema.set(schema, list);
    }
    return schemaResult(profile, String(profile.config.database ?? ''), bySchema);
}

/** SQLite: the file's tables and views, in the one schema a file has ("main"). */
async function loadSqliteSchema(profile: Profile) {
    const [tables, columns] = await Promise.all([
        rust(profile, `SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name`, { limit: 20000 }),
        rust(profile, `SELECT m.name, p.name, p.type, p."notnull", p.cid, p.pk FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid`, { limit: 100000 }),
    ]);
    const file = String(profile.config.database ?? '').split(/[\\/]/).pop() ?? '';
    const list: TableEntry[] = (tables.rows as [string, string][]).map(([name, type]) => {
        const mine = columns.rows.filter((c) => c[0] === name);
        const primaryKey = mine
            .filter((c) => Number(c[5]) > 0)
            .sort((a, b) => Number(a[5]) - Number(b[5]))
            .map((c) => String(c[1]));
        return {
            ref: { engine: 'sqlite', kind: type === 'view' ? 'view' : 'table', database: file, schema: 'main', name, displayName: name },
            // SQLite columns may have no declared type; call those "any", as SQLite does.
            columns: mine.map((c) => ({ name: String(c[1]), type: String(c[2] || 'any'), nullable: Number(c[3]) === 0 && Number(c[5]) === 0, ordinal: Number(c[4]) + 1 })),
            rowCountEstimate: null,
            ...(primaryKey.length ? { primaryKey } : {}),
        };
    });
    return schemaResult(profile, file, new Map(list.length ? [['main', list]] : []));
}

/** The row count a first preview reports (an import keeps it as the dataset's size): all the rows when the preview
 *  holds them, the schema's estimate when there is one, and for a SQLite file, which keeps no estimate, a count that
 *  may take up to five seconds. */
async function previewRowCount(profile: Profile, tableRef: TableRef, result: RustResult): Promise<number | null> {
    if (!result.truncated) return result.rows.length;
    const cached = (profile.schemaCache as { schemas?: { tables: TableEntry[] }[] } | undefined)?.schemas
        ?.flatMap((s) => s.tables)
        .find((t) => t.ref.name === tableRef.name && (t.ref.schema ?? '') === (tableRef.schema ?? ''))?.rowCountEstimate;
    if (typeof cached === 'number') return cached;
    return profile.engine === 'sqlite' ? countRows(profile, tableRef, 5000).catch(() => null) : null;
}

/** How many rows a table has: the engine's own estimate when it keeps one, else a count. */
async function countRows(profile: Profile, tableRef: TableRef, timeoutMs = 30000): Promise<number> {
    const exact = async () => Number((await rust(profile, `SELECT COUNT(*) AS count FROM ${qualified(profile.engine, tableRef)}`, { limit: 1, timeoutMs })).rows[0]?.[0] ?? 0);
    if (profile.engine === 'sqlite') return exact();
    const estimateSql =
        profile.engine === 'mysql'
            ? `SELECT table_rows AS estimate FROM information_schema.tables WHERE table_schema = ${literal('mysql', tableRef.schema || tableRef.database || String(profile.config.database ?? ''))} AND table_name = ${literal('mysql', tableRef.name)}`
            : `SELECT reltuples::bigint AS estimate FROM pg_class WHERE oid = ${literal(profile.engine, [tableRef.schema, tableRef.name].filter(Boolean).join('.'))}::regclass`;
    const estimate = await rust(profile, estimateSql, { limit: 1 }).catch(() => null);
    const guess = Number(estimate?.rows[0]?.[0] ?? 0);
    return guess > 0 ? guess : exact();
}

/** A dataset token is a pointer to a table; with no server to sign it, it is the table's address, kept in this app. */
const encodeToken = (payload: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
const decodeToken = (token: string) => JSON.parse(decodeURIComponent(escape(atob(token)))) as { connectionId: string; tableRef: TableRef; previewLimit?: number; rowCountEstimate?: number | null };

function profileOr404(id: string): Profile {
    const profile = readProfiles().find((p) => p.id === id);
    if (!profile) throw Object.assign(new Error('Not found'), { status: 404 });
    return profile;
}

const failure = (error: unknown) => json({ error: message(error) }, (error as { status?: number }).status ?? 502);

export function registerDatabaseRoutes(): void {
    registerRoute(
        (p) => p === '/api/studio/database/connections',
        async (request) => {
            await scrubStoredConnectionStrings();
            if (request.method === 'GET') return json({ connections: readProfiles().map(publicProfile) });
            const body = (await request.json().catch(() => null)) as { name?: string; engine?: string; adminMode?: boolean; writePolicy?: Profile['writePolicy']; config?: Record<string, unknown>; secrets?: Record<string, unknown> } | null;
            if (!body?.name || !body.engine) return json({ error: 'Enter a name and choose a database.' }, 400);
            if (!SUPPORTED.has(body.engine)) return json({ error: `${body.engine} connections are not available in DLWAY Desktop yet. PostgreSQL, MySQL and SQLite are.` }, 400);
            const { config, connectionString } = withoutConnectionString(body.config);
            const id = crypto.randomUUID();
            const now = new Date().toISOString();
            const profile: Profile = {
                id,
                name: body.name,
                engine: body.engine,
                adminMode: !!body.adminMode,
                writePolicy: body.writePolicy ?? { mode: 'off', tables: [], maxRows: 20000 },
                config,
                lastTestedAt: null,
                lastTestStatus: null,
                lastTestMessage: null,
                lastTestLatencyMs: null,
                createdAt: now,
                updatedAt: now,
            };
            const secretJson = JSON.stringify({ ...(connectionString ? { connectionString } : {}), ...body.secrets });
            if (secretJson !== '{}') await secrets.set(secretName(id), secretJson);
            writeProfiles([...readProfiles(), profile]);
            return json({ connection: publicProfile(profile) }, 201);
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/database\/connections\/[^/]+$/.test(p),
        async (request, url) => {
            const id = decodeURIComponent(url.pathname.split('/').pop() ?? '');
            const profiles = readProfiles();
            const index = profiles.findIndex((p) => p.id === id);
            if (index < 0) return json({ error: 'Not found' }, 404);
            if (request.method === 'DELETE') {
                await secrets.delete(secretName(id)).catch(() => {});
                await invoke('db_forget', { id }).catch(() => {});
                writeProfiles(profiles.filter((p) => p.id !== id));
                return json({ ok: true });
            }
            const body = (await request.json().catch(() => ({}))) as { name?: string; adminMode?: boolean; writePolicy?: Profile['writePolicy']; config?: Record<string, unknown>; secrets?: Record<string, unknown> };
            const { config, connectionString } = withoutConnectionString(body.config);
            const next: Profile = { ...profiles[index], ...(body.name ? { name: body.name } : {}), ...(body.adminMode !== undefined ? { adminMode: body.adminMode } : {}), ...(body.writePolicy ? { writePolicy: body.writePolicy } : {}), ...(body.config ? { config: withoutConnectionString({ ...profiles[index].config, ...config }).config } : {}), schemaCache: undefined, updatedAt: new Date().toISOString() };
            const newSecrets = { ...(connectionString ? { connectionString } : {}), ...body.secrets };
            if (Object.keys(newSecrets).length) await secrets.set(secretName(id), JSON.stringify(newSecrets));
            await invoke('db_forget', { id }).catch(() => {});
            profiles[index] = next;
            writeProfiles(profiles);
            return json({ connection: publicProfile(next) });
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/database\/connections\/[^/]+\/test$/.test(p),
        async (_request, url) => {
            try {
                const profile = profileOr404(url.pathname.split('/').slice(-2)[0]);
                const profiles = readProfiles();
                const save = (patch: Partial<Profile>) => writeProfiles(profiles.map((p) => (p.id === profile.id ? { ...p, ...patch } : p)));
                try {
                    const result = await invoke<{ message: string; latencyMs: number }>('db_test', { id: profile.id, config: rustConfig(profile) });
                    save({ lastTestedAt: new Date().toISOString(), lastTestStatus: 'ok', lastTestMessage: result.message, lastTestLatencyMs: result.latencyMs });
                    return json({ ok: true, message: result.message, latencyMs: result.latencyMs });
                } catch (error) {
                    save({ lastTestedAt: new Date().toISOString(), lastTestStatus: 'failed', lastTestMessage: message(error), lastTestLatencyMs: null });
                    return json({ ok: false, error: message(error) }, 400);
                }
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/database\/connections\/[^/]+\/schema$/.test(p),
        async (_request, url) => {
            try {
                const profile = profileOr404(url.pathname.split('/').slice(-2)[0]);
                if (url.searchParams.get('refresh') !== 'true' && profile.schemaCache) return json({ schema: profile.schemaCache, cached: true });
                const schema = await loadSchema(profile);
                writeProfiles(readProfiles().map((p) => (p.id === profile.id ? { ...p, schemaCache: schema } : p)));
                return json({ schema, cached: false });
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/database\/connections\/[^/]+\/preview$/.test(p),
        async (request, url) => {
            try {
                const profile = profileOr404(url.pathname.split('/').slice(-2)[0]);
                const body = (await request.json()) as { tableRef: TableRef; limit?: number; offset?: number; format?: string };
                const limit = Math.max(1, Math.min(10000, Math.floor(body.limit ?? 100)));
                const offset = Math.max(0, Math.floor(body.offset ?? 0));
                const result = await rust(profile, `SELECT * FROM ${qualified(profile.engine, body.tableRef)}`, { limit, offset });
                return rowsResponse(result, offset, body.format ?? url.searchParams.get('format'), offset === 0 ? await previewRowCount(profile, body.tableRef, result) : null);
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/database\/connections\/[^/]+\/count$/.test(p),
        async (request, url) => {
            try {
                const profile = profileOr404(url.pathname.split('/').slice(-2)[0]);
                const { tableRef } = (await request.json()) as { tableRef: TableRef };
                return json({ count: await countRows(profile, tableRef) });
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/database\/connections\/[^/]+\/aggregate$/.test(p),
        async (request, url) => {
            try {
                const profile = profileOr404(url.pathname.split('/').slice(-2)[0]);
                const body = (await request.json()) as { tableRef: TableRef; groupBy: string; measures: { field: string; agg: 'sum' | 'avg' | 'count' | 'min' | 'max' }[] };
                const sql = buildAggSql(body.tableRef as never, { groupBy: body.groupBy, measures: body.measures }, profile.engine === 'mysql' || profile.engine === 'redshift' ? profile.engine : 'postgres');
                const result = await rust(profile, sql, { limit: 5000 });
                const rows = result.rows.map((row) => Object.fromEntries(result.headers.map((h, i) => [h, typeof row[i] === 'string' && row[i] !== '' && !Number.isNaN(Number(row[i])) && h !== 'name' ? Number(row[i]) : row[i]])));
                return json({ rows, totalRows: rows.length });
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/database\/connections\/[^/]+\/query$/.test(p),
        async (request, url) => {
            try {
                const profile = profileOr404(url.pathname.split('/').slice(-2)[0]);
                const body = (await request.json()) as { sql: string; params?: Record<string, unknown>; initSql?: string[]; limit?: number; timeoutMs?: number };
                if (body.params && Object.keys(body.params).length) return json({ error: 'Named parameters are not supported in DLWAY Desktop yet. Write the value into the query.' }, 400);
                if (body.initSql?.length) return json({ error: 'Session SQL is not supported in DLWAY Desktop yet. Put the setting in the query.' }, 400);
                const limit = Math.max(1, Math.min(50000, Math.floor(body.limit ?? 1000)));
                const result = await rust(profile, body.sql, { limit, timeoutMs: body.timeoutMs });
                return json({ headers: result.headers, rows: result.rows.map((r) => r.map(cell)), columns: result.columns, truncated: result.truncated, elapsedMs: result.elapsedMs, limit, sent: body.sql });
            } catch (error) {
                return json({ error: message(error) }, 400);
            }
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/database\/connections\/[^/]+\/writes?$/.test(p),
        () => json({ error: 'Writing to a database is not available in DLWAY Desktop yet.' }, 501),
    );

    registerRoute(
        (p) => p === '/api/studio/database/datasets/token',
        async (request) => {
            try {
                const body = (await request.json()) as { connectionId: string; tableRef: TableRef; rowCountEstimate?: number | null; previewLimit?: number };
                profileOr404(body.connectionId);
                const token = encodeToken(body);
                const binding = { sourceKind: 'databaseQuery', connectionId: body.connectionId, serverDatasetId: token, tableRef: body.tableRef, queryBacked: true, rowCountEstimate: body.rowCountEstimate ?? null, previewLimit: body.previewLimit ?? 100, createdAt: Date.now() };
                return json({ token, binding });
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => p === '/api/studio/database/datasets/batch',
        async (request) => {
            try {
                const body = (await request.json()) as { token: string; limit?: number; offset?: number; format?: string };
                const bound = decodeToken(body.token);
                const profile = profileOr404(bound.connectionId);
                const limit = Math.max(1, Math.min(50000, Math.floor(body.limit ?? 1000)));
                const offset = Math.max(0, Math.floor(body.offset ?? 0));
                const result = await rust(profile, `SELECT * FROM ${qualified(profile.engine, bound.tableRef)}`, { limit, offset });
                return rowsResponse(result, offset, body.format);
            } catch (error) {
                return failure(error);
            }
        },
    );
}
