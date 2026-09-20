// Database Query Optimizer panel — Postgres/SQLite slow queries, a guarded
// EXPLAIN/EXPLAIN ANALYZE visualizer, index recommendations, and a schema
// inspector. See catalog/plans/12-db-query-optimizer.md.
//
// MySQL is listed in the connection dialog but disabled — see
// db_optimizer.rs's module docs for why (a real sqlx-mysql/rand version
// conflict in this workspace, not an oversight).

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { dbOptimizerRepository } from '../../../infrastructure/modules/dbOptimizer';
import type { DbConn, DbTestResult, SlowQueriesResult, SchemaTable } from '../../../domain/modules/dbOptimizer';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner, PanelTabs } from '../ModulePanelShell';
import ConnectionDialog from './ConnectionDialog';
import SlowQueriesTable from './SlowQueriesTable';
import AnalyzeView from './AnalyzeView';
import SchemaInspector from './SchemaInspector';

type ViewId = 'slow' | 'analyze' | 'schema';

const DbOptimizerPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'db-query-optimizer';

    const [profiles, setProfiles] = useState<DbConn[]>([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [view, setView] = useState<ViewId>('slow');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [showDialog, setShowDialog] = useState(false);
    const [editingConn, setEditingConn] = useState<DbConn | undefined>(undefined);

    const [slowQueries, setSlowQueries] = useState<SlowQueriesResult | null>(null);
    const [schemaTables, setSchemaTables] = useState<SchemaTable[]>([]);
    const [analyzeSql, setAnalyzeSql] = useState('');

    const selected = profiles.find((p) => p.id === selectedId) ?? null;

    const refreshProfiles = useCallback(async () => {
        try {
            const list = await dbOptimizerRepository.connList();
            setProfiles(list);
            if (!selectedId && list.length > 0) setSelectedId(list[0].id);
        } catch (e) {
            setError(String(e));
        }
    }, [selectedId]);

    useEffect(() => {
        if (open) void refreshProfiles();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const loadSlowQueries = useCallback(async () => {
        if (!selected || !activeRoot) return;
        setLoading(true);
        setError(null);
        try {
            setSlowQueries(await dbOptimizerRepository.slowQueries(selected.id, activeRoot, 100));
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }, [selected, activeRoot]);

    const loadSchema = useCallback(async () => {
        if (!selected) return;
        setLoading(true);
        setError(null);
        try {
            setSchemaTables(await dbOptimizerRepository.schema(selected.id));
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }, [selected]);

    useEffect(() => {
        if (!selected) return;
        if (view === 'slow') void loadSlowQueries();
        if (view === 'schema') void loadSchema();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selected, view]);

    const saveConn = async (conn: DbConn, password?: string) => {
        await dbOptimizerRepository.connSave(conn, password);
        await refreshProfiles();
        setSelectedId(conn.id);
    };

    const testConn = async (conn: DbConn, password?: string): Promise<DbTestResult> => dbOptimizerRepository.test(conn, password);

    const deleteSelected = async () => {
        if (!selected) return;
        await dbOptimizerRepository.connDelete(selected.id);
        setSelectedId(null);
        setSlowQueries(null);
        setSchemaTables([]);
        await refreshProfiles();
    };

    const status = selected ? `${selected.engine}@${selected.label || selected.host || selected.file}` : undefined;

    return (
        <ModulePanelShell
            moduleId="db-query-optimizer"
            title="Query Optimizer"
            codicon="database"
            status={status}
            actions={
                <>
                    {profiles.length > 0 && (
                        <select className="settings-select" value={selectedId ?? ''} onChange={(e) => setSelectedId(e.target.value)}>
                            {profiles.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.label || `${p.engine}:${p.host ?? p.file}`}
                                </option>
                            ))}
                        </select>
                    )}
                    <button
                        type="button"
                        className="settings-button"
                        onClick={() => {
                            setEditingConn(undefined);
                            setShowDialog(true);
                        }}
                    >
                        + Conn
                    </button>
                    {selected && (
                        <button
                            type="button"
                            className="settings-button"
                            onClick={() => {
                                setEditingConn(selected);
                                setShowDialog(true);
                            }}
                        >
                            Edit
                        </button>
                    )}
                    {selected && (
                        <button type="button" className="settings-button danger" onClick={deleteSelected}>
                            Delete
                        </button>
                    )}
                    {selected && (
                        <PanelTabs
                            tabs={[
                                { id: 'slow', label: 'Slow Queries' },
                                { id: 'analyze', label: 'Analyze' },
                                { id: 'schema', label: 'Schema' },
                            ]}
                            active={view}
                            onChange={(id) => setView(id as ViewId)}
                        />
                    )}
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="database" message="Open a folder to use Query Optimizer." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && profiles.length === 0 && !error && (
                <PanelEmptyState codicon="database" message="No database connections configured yet." action={{ label: 'Add connection', onClick: () => setShowDialog(true) }} />
            )}
            {activeRoot && profiles.length > 0 && !selected && <PanelEmptyState codicon="database" message="Select a connection." />}
            {activeRoot && selected && !error && loading && <PanelSpinner />}
            {activeRoot && selected && !loading && (
                <div style={{ height: '100%', overflow: 'hidden' }}>
                    {view === 'slow' && slowQueries && (
                        <SlowQueriesTable
                            result={slowQueries}
                            onAnalyze={(sql) => {
                                setAnalyzeSql(sql);
                                setView('analyze');
                            }}
                        />
                    )}
                    {view === 'analyze' && <AnalyzeView connId={selected.id} initialSql={analyzeSql} onSqlConsumed={() => setAnalyzeSql('')} />}
                    {view === 'schema' && <SchemaInspector tables={schemaTables} />}
                </div>
            )}
            {showDialog && <ConnectionDialog initial={editingConn} onSave={saveConn} onTest={testConn} onClose={() => setShowDialog(false)} />}
        </ModulePanelShell>
    );
};

export default DbOptimizerPanel;
