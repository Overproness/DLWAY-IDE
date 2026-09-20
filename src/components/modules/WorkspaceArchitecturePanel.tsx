// Standalone Architecture Visualizer panel. Full-screen overlay over the
// workbench via the shared ModulePanelShell, real workspace data via
// workspace_architecture_graph (containment + resolved import edges +
// cycle detection).

import React, { useEffect, useState, useCallback } from 'react';
import { useStore } from '../../store';
import { fetchArchitectureGraph, type ArchitectureGraphData } from '../../infrastructure/workspaceArchitecture';
import ArchitectureGraph, { type DepsMode } from './ArchitectureGraph';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from './ModulePanelShell';
import { toJson, toMermaid, toSvgString, svgStringToPngBlob, type SchematicNode, type SchematicEdge } from './archExport';

const WorkspaceArchitecturePanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const [graph, setGraph] = useState<ArchitectureGraphData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [depsMode, setDepsMode] = useState<DepsMode>('containment');
    const [focusedCycle, setFocusedCycle] = useState<string[] | null>(null);
    const [showCycles, setShowCycles] = useState(false);
    const [message, setMessage] = useState('');

    const open = activeModulePanel === 'architecture-visualizer';

    useEffect(() => {
        if (!open) return;
        setLoading(true);
        setError(null);
        fetchArchitectureGraph(activeRoot || undefined)
            .then(setGraph)
            .catch((e) => setError(String(e)))
            .finally(() => setLoading(false));
    }, [open, activeRoot]);

    const doExport = useCallback(
        async (kind: 'json' | 'mermaid' | 'png') => {
            if (!graph) return;
            const model = { files: graph.files, imports: graph.imports, cycles: graph.cycles };
            try {
                if (kind === 'json') {
                    await navigator.clipboard.writeText(toJson(model));
                    setMessage('Copied JSON to clipboard');
                } else if (kind === 'mermaid') {
                    await navigator.clipboard.writeText(toMermaid(model));
                    setMessage('Copied Mermaid diagram to clipboard');
                } else {
                    const nodes: SchematicNode[] = graph.files.map((f, i) => ({
                        id: f.path,
                        label: f.path,
                        x: (i % 6) * 220,
                        y: Math.floor(i / 6) * 60,
                        width: 200,
                        height: 40,
                        color: '#60a5fa',
                    }));
                    const edges: SchematicEdge[] = graph.imports.map((e) => ({
                        fromId: e.from,
                        toId: e.to,
                        color: '#60a5fa',
                    }));
                    const width = 220 * 6;
                    const height = Math.ceil(nodes.length / 6) * 60 + 40;
                    const svg = toSvgString(nodes, edges, width, height);
                    const blob = await svgStringToPngBlob(svg, width, height);
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'architecture.png';
                    a.click();
                    URL.revokeObjectURL(url);
                    setMessage('Exported architecture.png');
                }
            } catch (e) {
                setMessage(String(e));
            }
            setTimeout(() => setMessage(''), 3000);
        },
        [graph],
    );

    return (
        <ModulePanelShell
            moduleId="architecture-visualizer"
            title="Architecture Visualizer"
            codicon="type-hierarchy-sub"
            status={loading ? 'analyzing workspace…' : graph ? `${graph.files.length} source files · ${graph.imports.length} edges` : undefined}
            actions={
                graph && !loading ? (
                    <>
                        <input
                            className="settings-input"
                            style={{ width: 160, fontSize: 11 }}
                            placeholder="Search files…"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                        />
                        <select
                            className="settings-select"
                            style={{ fontSize: 11 }}
                            value={depsMode}
                            onChange={(e) => setDepsMode(e.target.value as DepsMode)}
                        >
                            <option value="containment">Containment only</option>
                            <option value="imports">Imports</option>
                            <option value="both">Imports + containment</option>
                        </select>
                        {graph.cycles.length > 0 && (
                            <button
                                type="button"
                                className="settings-badge"
                                style={{ background: '#78350f', cursor: 'pointer', border: 'none' }}
                                onClick={() => setShowCycles((v) => !v)}
                                title="Import cycles detected"
                            >
                                Cycles: {graph.cycles.length} ⚠
                            </button>
                        )}
                        <button type="button" className="settings-button" onClick={() => doExport('png')}>PNG</button>
                        <button type="button" className="settings-button" onClick={() => doExport('json')}>JSON</button>
                        <button type="button" className="settings-button" onClick={() => doExport('mermaid')}>Mermaid</button>
                    </>
                ) : undefined
            }
        >
            {error && <PanelErrorBanner message={`Could not analyze the workspace: ${error}`} />}
            {!error && loading && <PanelSpinner />}
            {!error && !loading && graph && graph.files.length === 0 && (
                <PanelEmptyState codicon="type-hierarchy-sub" message="No source files with symbols found in this workspace." />
            )}
            {!error && !loading && graph && graph.files.length > 0 && (
                <div style={{ position: 'relative', width: '100%', height: '100%' }}>
                    <ArchitectureGraph
                        files={graph.files}
                        imports={graph.imports}
                        cycles={graph.cycles}
                        depsMode={depsMode}
                        searchQuery={search}
                        focusedCycle={focusedCycle}
                    />
                    {showCycles && (
                        <div
                            style={{
                                position: 'absolute',
                                top: 8,
                                right: 8,
                                width: 320,
                                maxHeight: 300,
                                overflowY: 'auto',
                                background: 'var(--color-surface-overlay)',
                                border: '1px solid var(--color-border)',
                                borderRadius: 'var(--radius-md)',
                                boxShadow: 'var(--shadow-md)',
                                padding: 8,
                                zIndex: 10,
                            }}
                        >
                            <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Import cycles</div>
                            {graph.cycles.map((cycle, i) => (
                                <div
                                    key={i}
                                    style={{
                                        fontSize: 10,
                                        fontFamily: 'var(--font-mono)',
                                        padding: '4px 6px',
                                        borderRadius: 4,
                                        cursor: 'pointer',
                                        background: focusedCycle === cycle ? 'var(--color-active)' : 'transparent',
                                    }}
                                    onClick={() => setFocusedCycle(cycle)}
                                >
                                    {cycle.length > 5
                                        ? `${cycle[0]} → … (${cycle.length - 1} files) → ${cycle[0]}`
                                        : cycle.join(' → ')}
                                </div>
                            ))}
                        </div>
                    )}
                    {message && (
                        <div
                            style={{
                                position: 'absolute',
                                bottom: 8,
                                left: 8,
                                fontSize: 11,
                                padding: '4px 8px',
                                background: 'var(--color-surface-overlay)',
                                border: '1px solid var(--color-border)',
                                borderRadius: 'var(--radius-md)',
                            }}
                        >
                            {message}
                        </div>
                    )}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default WorkspaceArchitecturePanel;
