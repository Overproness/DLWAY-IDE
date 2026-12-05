// The IDE's own notebook editor (docs/native-port/15 item 5, docs/mvs/04-ide-core.md C-2): a .ipynb opens as cells,
// code runs in the project's Python through DLWAY's kernel (no Jupyter to install), outputs show as Jupyter shows
// them (text, tables, images, errors), and the file is saved as a normal notebook.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import DOMPurify from 'dompurify';
import { useStore } from '../../store';
import type { EditorTab } from '../../store/types';
import { applyMessage, emptyCell, parseNotebook, serializeNotebook, stripAnsi, type CellType, type Notebook, type NotebookCell, type NotebookOutput } from '../../domain/notebook/nbformat';
import { kernelFor, existingKernel } from '../../application/notebook/notebookKernels';
import type { KernelState } from '../../application/notebook/kernelSession';
import { NOTEBOOK_COMMAND_EVENT, type NotebookCommandDetail } from '../../application/notebook/notebookCommands';
import { parseMarkdown } from '../../lib/markdown';
import { saveActiveFile } from '../../application/editor/saveFile';

const toolbarButton: React.CSSProperties = { background: 'transparent', color: 'inherit', border: '1px solid var(--vscode-panel-border)', borderRadius: 4, padding: '3px 9px', fontSize: 12, cursor: 'pointer' };
const text = (value: unknown) => (Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : '');

const OutputView: React.FC<{ output: NotebookOutput }> = ({ output }) => {
    const pre: React.CSSProperties = { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'var(--vscode-editor-font-family, monospace)', fontSize: 12 };
    if (output.output_type === 'stream') return <pre style={{ ...pre, color: output.name === 'stderr' ? 'var(--vscode-errorForeground)' : undefined }}>{text(output.text)}</pre>;
    if (output.output_type === 'error') return <pre style={{ ...pre, color: 'var(--vscode-errorForeground)' }}>{stripAnsi((output.traceback ?? []).join('\n')) || `${output.ename}: ${output.evalue}`}</pre>;
    const data = output.data ?? {};
    if (typeof data['image/png'] === 'string') return <img alt="output" src={`data:image/png;base64,${data['image/png']}`} style={{ maxWidth: '100%', background: 'white' }} />;
    if (typeof data['image/jpeg'] === 'string') return <img alt="output" src={`data:image/jpeg;base64,${data['image/jpeg']}`} style={{ maxWidth: '100%' }} />;
    if (data['image/svg+xml']) return <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(text(data['image/svg+xml']), { USE_PROFILES: { svg: true } }) }} />;
    if (data['text/html']) return <div className="notebook-html-output" style={{ overflowX: 'auto', fontSize: 12 }} dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(text(data['text/html'])) }} />;
    if (data['text/markdown']) return <div style={{ fontSize: 13 }} dangerouslySetInnerHTML={{ __html: parseMarkdown(text(data['text/markdown'])) }} />;
    return <pre style={pre}>{text(data['text/plain'])}</pre>;
};

interface CellProps {
    cell: NotebookCell;
    selected: boolean;
    running: boolean;
    onSelect(): void;
    onChange(source: string): void;
    onRun(advance: boolean): void;
}

const CodeCell: React.FC<CellProps> = ({ cell, selected, running, onSelect, onChange, onRun }) => {
    const lines = Math.max(1, cell.source.split('\n').length);
    const runRef = useRef(onRun);
    runRef.current = onRun;
    return (
        <div onMouseDown={onSelect} style={{ display: 'flex', gap: 8, padding: '6px 8px', borderLeft: `3px solid ${selected ? 'var(--brand-primary, var(--vscode-focusBorder))' : 'transparent'}` }}>
            <div style={{ width: 54, flexShrink: 0, textAlign: 'right', fontFamily: 'var(--vscode-editor-font-family, monospace)', fontSize: 11, opacity: 0.6, paddingTop: 6 }}>
                <button type="button" title="Run cell (Shift+Enter)" aria-label="Run cell" onClick={() => onRun(false)} style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, marginRight: 4 }}>
                    <i className={`codicon codicon-${running ? 'loading codicon-modifier-spin' : 'play'}`} style={{ fontFamily: 'codicon', fontStyle: 'normal' }} />
                </button>
                [{running ? '*' : (cell.execution_count ?? ' ')}]
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ border: '1px solid var(--vscode-panel-border)', borderRadius: 4, overflow: 'hidden' }}>
                    <MonacoEditor
                        height={Math.min(lines, 40) * 19 + 12}
                        language="python"
                        theme={document.documentElement.classList.contains('light') ? 'vs' : 'vs-dark'}
                        value={cell.source}
                        onChange={(value) => onChange(value ?? '')}
                        onMount={(editor, monaco) => {
                            editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => runRef.current(true));
                            editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current(false));
                        }}
                        options={{ minimap: { enabled: false }, lineNumbers: 'off', scrollBeyondLastLine: false, automaticLayout: true, fontSize: 13, folding: false, glyphMargin: false, renderLineHighlight: 'none', overviewRulerLanes: 0, scrollbar: { vertical: 'hidden', alwaysConsumeMouseWheel: false }, padding: { top: 6, bottom: 6 } }}
                    />
                </div>
                {cell.outputs.length > 0 && (
                    <div style={{ padding: '6px 2px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {cell.outputs.map((output, i) => (
                            <OutputView key={i} output={output} />
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};

const MarkdownCell: React.FC<CellProps & { editing: boolean; setEditing(v: boolean): void }> = ({ cell, selected, onSelect, onChange, editing, setEditing, onRun }) => (
    <div onMouseDown={onSelect} onDoubleClick={() => setEditing(true)} style={{ padding: '6px 8px 6px 70px', borderLeft: `3px solid ${selected ? 'var(--brand-primary, var(--vscode-focusBorder))' : 'transparent'}` }}>
        {editing || !cell.source.trim() ? (
            <textarea
                autoFocus={editing}
                value={cell.source}
                placeholder="Markdown (Shift+Enter to show it)"
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.shiftKey) {
                        e.preventDefault();
                        setEditing(false);
                        onRun(true);
                    }
                }}
                rows={Math.max(2, cell.source.split('\n').length)}
                style={{ width: '100%', boxSizing: 'border-box', background: 'var(--vscode-input-background)', color: 'var(--vscode-input-foreground)', border: '1px solid var(--vscode-panel-border)', borderRadius: 4, fontFamily: 'var(--vscode-editor-font-family, monospace)', fontSize: 13, padding: 6 }}
            />
        ) : (
            <div className="markdown-body" style={{ fontSize: 14 }} dangerouslySetInnerHTML={{ __html: parseMarkdown(cell.source) }} />
        )}
    </div>
);

const NotebookEditor: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const root = useStore((s) => s.activeRoot) || '';
    const [notebook, setNotebook] = useState<Notebook | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState(0);
    const [editing, setEditing] = useState<string | null>(null);
    const [running, setRunning] = useState<Set<string>>(new Set());
    const [kernelState, setKernelState] = useState<KernelState>(existingKernel(tab.path)?.state ?? 'disconnected');
    const [kernelName, setKernelName] = useState(existingKernel(tab.path)?.displayName ?? '');
    const notebookRef = useRef<Notebook | null>(null);

    useEffect(() => {
        try {
            const parsed = parseNotebook(tab.content);
            setNotebook(parsed);
            notebookRef.current = parsed;
        } catch (e) {
            setError(String(e));
        }
        // Read once per tab: later changes come from this editor.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab.id]);

    /** Puts the notebook back into the tab, so Save writes it. */
    const commit = useCallback(
        (next: Notebook, modified = true) => {
            notebookRef.current = next;
            setNotebook(next);
            const content = serializeNotebook(next);
            useStore.setState((s) => ({ tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, content, isModified: modified || t.isModified } : t)) }));
        },
        [tab.id],
    );

    const updateCell = useCallback(
        (id: string, change: (cell: NotebookCell) => NotebookCell, modified = true) => {
            const current = notebookRef.current;
            if (!current) return;
            commit({ ...current, cells: current.cells.map((c) => (c.id === id ? change(c) : c)) }, modified);
        },
        [commit],
    );

    const kernel = useMemo(() => (root ? kernelFor(tab.path, root) : null), [root, tab.path]);
    useEffect(() => {
        if (!kernel) return;
        kernel.onState = (state) => {
            setKernelState(state);
            setKernelName(kernel.displayName);
        };
        return () => {
            kernel.onState = () => {};
        };
    }, [kernel]);

    const ensureKernel = useCallback(async () => {
        if (!kernel) throw new Error('Open the project folder to run cells.');
        if (kernel.state === 'disconnected' || kernel.state === 'dead') await kernel.start();
    }, [kernel]);

    const runCell = useCallback(
        async (id: string) => {
            const cell = notebookRef.current?.cells.find((c) => c.id === id);
            if (!cell || cell.cell_type !== 'code') return;
            setRunning((r) => new Set(r).add(id));
            updateCell(id, (c) => ({ ...c, outputs: [] }), false);
            try {
                await ensureKernel();
                let outputs: NotebookOutput[] = [];
                let count: number | null = null;
                await kernel!.run(cell.source, {
                    onMessage(type, content) {
                        if (type === 'execute_reply' && typeof content.execution_count === 'number') count = content.execution_count;
                        if (type === 'execute_result' && typeof content.execution_count === 'number') count = content.execution_count;
                        const next = applyMessage(outputs, type, content);
                        if (next !== outputs) {
                            outputs = next;
                            const shown = outputs;
                            updateCell(id, (c) => ({ ...c, outputs: shown }), false);
                        }
                    },
                });
                const final = outputs;
                updateCell(id, (c) => ({ ...c, outputs: final, execution_count: count }), true);
            } catch (e) {
                updateCell(id, (c) => ({ ...c, outputs: [{ output_type: 'error', ename: 'Error', evalue: String(e), traceback: [String(e instanceof Error ? e.message : e)] }] }), false);
            } finally {
                setRunning((r) => {
                    const next = new Set(r);
                    next.delete(id);
                    return next;
                });
            }
        },
        [ensureKernel, kernel, updateCell],
    );

    const addCell = (type: CellType, at: number) => {
        const current = notebookRef.current;
        if (!current) return;
        const cells = [...current.cells];
        cells.splice(at, 0, emptyCell(type));
        commit({ ...current, cells });
        setSelected(at);
    };

    const runAndAdvance = (index: number, advance: boolean) => {
        const cell = notebookRef.current?.cells[index];
        if (!cell) return;
        if (cell.cell_type === 'code') void runCell(cell.id);
        else setEditing(null);
        if (advance) {
            if (index === (notebookRef.current?.cells.length ?? 0) - 1) addCell('code', index + 1);
            else setSelected(index + 1);
        }
    };

    const runAll = async () => {
        for (const cell of notebookRef.current?.cells ?? []) if (cell.cell_type === 'code') await runCell(cell.id);
    };

    const removeSelected = () => {
        const current = notebookRef.current;
        if (!current || current.cells.length <= 1) return;
        commit({ ...current, cells: current.cells.filter((_, i) => i !== selected) });
        setSelected((s) => Math.max(0, s - 1));
    };

    const move = (by: number) => {
        const current = notebookRef.current;
        if (!current) return;
        const to = selected + by;
        if (to < 0 || to >= current.cells.length) return;
        const cells = [...current.cells];
        [cells[selected], cells[to]] = [cells[to], cells[selected]];
        commit({ ...current, cells });
        setSelected(to);
    };

    const clearOutputs = () => {
        const current = notebookRef.current;
        if (current) commit({ ...current, cells: current.cells.map((c) => ({ ...c, outputs: [], execution_count: null })) });
    };

    // The palette's notebook commands (application/notebook/notebookCommands.ts) for this tab.
    const actions = useRef({ runAll, clearOutputs });
    actions.current = { runAll, clearOutputs };
    useEffect(() => {
        const onCommand = (event: Event) => {
            const { path, action } = (event as CustomEvent<NotebookCommandDetail>).detail;
            if (path !== tab.path) return;
            if (action === 'runAll') void actions.current.runAll();
            else if (action === 'clearOutputs') actions.current.clearOutputs();
            else if (action === 'interrupt') void existingKernel(tab.path)?.interrupt();
            else if (action === 'restart') void existingKernel(tab.path)?.restart();
        };
        window.addEventListener(NOTEBOOK_COMMAND_EVENT, onCommand);
        return () => window.removeEventListener(NOTEBOOK_COMMAND_EVENT, onCommand);
    }, [tab.path]);

    if (error) return <div style={{ padding: 24, fontSize: 13 }}>This notebook could not be read: {error}</div>;
    if (!notebook) return <div style={{ padding: 24, fontSize: 13, opacity: 0.7 }}>Reading…</div>;

    const stateLabel = kernelState === 'disconnected' ? 'Python starts when a cell runs' : kernelState === 'busy' ? 'Running…' : kernelState === 'starting' ? 'Starting Python…' : kernelState === 'dead' ? 'Python stopped' : 'Idle';
    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderBottom: '1px solid var(--vscode-panel-border)', flexShrink: 0, flexWrap: 'wrap' }}>
                <button type="button" style={toolbarButton} onClick={() => addCell('code', selected + 1)}>+ Code</button>
                <button type="button" style={toolbarButton} onClick={() => addCell('markdown', selected + 1)}>+ Markdown</button>
                <button type="button" style={toolbarButton} onClick={() => void runAll()}>Run All</button>
                <button type="button" style={toolbarButton} onClick={() => void existingKernel(tab.path)?.interrupt()} disabled={kernelState !== 'busy'}>Interrupt</button>
                <button type="button" style={toolbarButton} onClick={() => void existingKernel(tab.path)?.restart()} disabled={kernelState === 'disconnected'}>Restart</button>
                <button type="button" style={toolbarButton} onClick={clearOutputs}>Clear Outputs</button>
                <button type="button" style={toolbarButton} onClick={() => move(-1)} title="Move cell up">↑</button>
                <button type="button" style={toolbarButton} onClick={() => move(1)} title="Move cell down">↓</button>
                <button type="button" style={toolbarButton} onClick={removeSelected} title="Delete cell">Delete</button>
                <button type="button" style={toolbarButton} onClick={() => void saveActiveFile()}>Save</button>
                <span style={{ flex: 1 }} />
                <span style={{ fontSize: 12, opacity: 0.75 }} title="The project's Python, through DLWAY's kernel">
                    {kernelName || 'This computer'} · {stateLabel}
                </span>
            </div>
            <div style={{ flex: 1, overflow: 'auto', padding: '8px 0 80px' }}>
                {notebook.cells.map((cell, index) =>
                    cell.cell_type === 'code' ? (
                        <CodeCell key={cell.id} cell={cell} selected={index === selected} running={running.has(cell.id)} onSelect={() => setSelected(index)} onChange={(source) => updateCell(cell.id, (c) => ({ ...c, source }))} onRun={(advance) => runAndAdvance(index, advance)} />
                    ) : (
                        <MarkdownCell key={cell.id} cell={cell} selected={index === selected} running={false} editing={editing === cell.id} setEditing={(v) => setEditing(v ? cell.id : null)} onSelect={() => setSelected(index)} onChange={(source) => updateCell(cell.id, (c) => ({ ...c, source }))} onRun={(advance) => runAndAdvance(index, advance)} />
                    ),
                )}
            </div>
        </div>
    );
};

export default NotebookEditor;
