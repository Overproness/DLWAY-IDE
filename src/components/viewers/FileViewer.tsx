// Files that are not text, in an editor tab (docs/native-port/15 item 1, docs/mvs/04-ide-core.md C-5): pictures, PDFs,
// audio and video from their bytes; Parquet, Arrow and large CSV files as a grid read a page at a time by DuckDB in
// Rust; model files as a summary; anything else as the hex of its first bytes. Nothing here is ever loaded as text.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fileHead, modelSummary, tablePage, type TablePage } from '../../infrastructure/editor/viewerRepository';
import { openInDataHub } from '../../application/studio/openInDataHub';
import type { EditorTab } from '../../store/types';

const PAGE = 200;
/** Pictures, PDFs and media larger than this are not read into the window. */
const MAX_INLINE = 200 * 1024 * 1024;

const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);

const bar: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', borderBottom: '1px solid var(--vscode-panel-border)', fontSize: 12, flexShrink: 0 };
const button: React.CSSProperties = { background: 'var(--vscode-button-secondaryBackground, transparent)', color: 'var(--vscode-button-secondaryForeground, inherit)', border: '1px solid var(--vscode-panel-border)', borderRadius: 4, padding: '3px 10px', fontSize: 12, cursor: 'pointer' };
const message: React.CSSProperties = { padding: 24, fontSize: 13, opacity: 0.75 };

function useBlobUrl(path: string, size: number, mime: string | null): { url: string | null; error: string | null } {
    const [state, setState] = useState<{ url: string | null; error: string | null }>({ url: null, error: null });
    useEffect(() => {
        if (size > MAX_INLINE) {
            setState({ url: null, error: `${formatBytes(size)} is too large to show here.` });
            return;
        }
        let url: string | null = null;
        let live = true;
        fileHead(path, size)
            .then((bytes) => {
                if (!live) return;
                url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime ?? 'application/octet-stream' }));
                setState({ url, error: null });
            })
            .catch((error) => live && setState({ url: null, error: String(error) }));
        return () => {
            live = false;
            if (url) URL.revokeObjectURL(url);
        };
    }, [path, size, mime]);
    return state;
}

const ImageViewer: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const { url, error } = useBlobUrl(tab.path, tab.viewer!.size, tab.viewer!.mime);
    const [zoom, setZoom] = useState<'fit' | 'actual'>('fit');
    const [natural, setNatural] = useState<string>('');
    if (error) return <div style={message}>{error}</div>;
    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <div style={bar}>
                <span>{natural || 'Loading…'}</span>
                <span style={{ opacity: 0.6 }}>{formatBytes(tab.viewer!.size)}</span>
                <span style={{ flex: 1 }} />
                <button type="button" style={button} onClick={() => setZoom(zoom === 'fit' ? 'actual' : 'fit')}>{zoom === 'fit' ? 'Actual size' : 'Fit to window'}</button>
            </div>
            <div style={{ flex: 1, overflow: 'auto', display: 'flex', alignItems: zoom === 'fit' ? 'center' : 'flex-start', justifyContent: zoom === 'fit' ? 'center' : 'flex-start', background: 'repeating-conic-gradient(var(--vscode-editor-background) 0% 25%, var(--vscode-panel-border) 0% 50%) 50% / 16px 16px' }}>
                {url && <img src={url} alt={tab.filename} onLoad={(e) => setNatural(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)} style={zoom === 'fit' ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } : {}} />}
            </div>
        </div>
    );
};

const PdfViewer: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const { url, error } = useBlobUrl(tab.path, tab.viewer!.size, 'application/pdf');
    if (error) return <div style={message}>{error}</div>;
    return url ? <iframe title={tab.filename} src={url} style={{ width: '100%', height: '100%', border: 'none', background: 'white' }} /> : <div style={message}>Loading…</div>;
};

const MediaViewer: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const { url, error } = useBlobUrl(tab.path, tab.viewer!.size, tab.viewer!.mime);
    if (error) return <div style={message}>{error}</div>;
    if (!url) return <div style={message}>Loading…</div>;
    return (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
            {tab.viewer!.mime?.startsWith('video/') ? <video src={url} controls style={{ maxWidth: '100%', maxHeight: '100%' }} /> : <audio src={url} controls />}
        </div>
    );
};

const cellText = (value: unknown) => (value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));

const TableViewer: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const [page, setPage] = useState<TablePage | null>(null);
    const [offset, setOffset] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [opening, setOpening] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        setBusy(true);
        tablePage(tab.path, offset, PAGE)
            .then((next) => live && (setPage(next), setError(null)))
            .catch((e) => live && setError(String(e)))
            .finally(() => live && setBusy(false));
        return () => {
            live = false;
        };
    }, [tab.path, offset]);

    const total = page?.total ?? 0;
    const last = Math.max(0, Math.floor((total - 1) / PAGE) * PAGE);
    const go = useCallback((next: number) => setOffset(Math.min(Math.max(0, next), last)), [last]);
    const openHub = async () => {
        setOpening('Opening the Data Hub…');
        try {
            await openInDataHub([tab.path]);
            setOpening(null);
        } catch (e) {
            setOpening(String(e));
        }
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
            <div style={bar}>
                <span>{page ? `${total.toLocaleString()} rows × ${page.columns.length} columns` : 'Reading…'}</span>
                <span style={{ opacity: 0.6 }}>{formatBytes(tab.viewer!.size)}</span>
                <span style={{ flex: 1 }} />
                <button type="button" style={button} disabled={busy || offset === 0} onClick={() => go(0)} aria-label="First page">⏮</button>
                <button type="button" style={button} disabled={busy || offset === 0} onClick={() => go(offset - PAGE)} aria-label="Previous page">◀</button>
                <span style={{ minWidth: 150, textAlign: 'center' }}>{page ? `${(offset + 1).toLocaleString()}–${Math.min(offset + PAGE, total).toLocaleString()}` : ''}</span>
                <button type="button" style={button} disabled={busy || offset >= last} onClick={() => go(offset + PAGE)} aria-label="Next page">▶</button>
                <button type="button" style={button} disabled={busy || offset >= last} onClick={() => go(last)} aria-label="Last page">⏭</button>
                <button type="button" style={{ ...button, background: 'var(--vscode-button-background)', color: 'var(--vscode-button-foreground)', border: 'none' }} onClick={() => void openHub()}>
                    Open in Data Hub
                </button>
            </div>
            {opening && <div style={{ ...bar, opacity: 0.8 }}>{opening}</div>}
            {error && <div style={message}>{error}</div>}
            {page && (
                <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
                    <table style={{ borderCollapse: 'collapse', fontSize: 12, fontFamily: 'var(--vscode-editor-font-family, monospace)' }}>
                        <thead style={{ position: 'sticky', top: 0, background: 'var(--vscode-editor-background)', zIndex: 1 }}>
                            <tr>
                                <th style={{ padding: '4px 8px', textAlign: 'right', opacity: 0.5, borderBottom: '1px solid var(--vscode-panel-border)' }}>#</th>
                                {page.columns.map((c) => (
                                    <th key={c.name} style={{ padding: '4px 10px', textAlign: 'left', whiteSpace: 'nowrap', borderBottom: '1px solid var(--vscode-panel-border)' }}>
                                        {c.name}
                                        <span style={{ display: 'block', fontWeight: 400, opacity: 0.55, fontSize: 11 }}>{c.type}</span>
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {page.rows.map((row, i) => (
                                <tr key={offset + i}>
                                    <td style={{ padding: '2px 8px', textAlign: 'right', opacity: 0.5 }}>{(offset + i + 1).toLocaleString()}</td>
                                    {row.map((value, j) => (
                                        <td key={j} title={cellText(value)} style={{ padding: '2px 10px', whiteSpace: 'nowrap', maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', opacity: value === null ? 0.4 : 1 }}>
                                            {value === null ? 'null' : cellText(value)}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};

const ModelViewer: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const [summary, setSummary] = useState<Record<string, unknown> | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        modelSummary(tab.path).then(setSummary, (e) => setError(String(e)));
    }, [tab.path]);
    if (error) return <div style={message}>{error}</div>;
    if (!summary) return <div style={message}>Reading…</div>;
    const tensors = Array.isArray(summary.tensors) ? (summary.tensors as { name: string; dtype: string; shape: number[] }[]) : [];
    const entries = Array.isArray(summary.entries) ? (summary.entries as string[]) : [];
    return (
        <div style={{ padding: 20, fontSize: 13, overflow: 'auto', height: '100%' }}>
            <h3 style={{ margin: '0 0 8px' }}>{tab.filename}</h3>
            <div style={{ opacity: 0.75, marginBottom: 12 }}>
                {String(summary.format).toUpperCase()} model · {formatBytes(Number(summary.size))}
                {typeof summary.parameters === 'number' ? ` · ${summary.parameters.toLocaleString()} parameters in ${String(summary.tensorCount)} tensors` : ''}
                {typeof summary.ggufVersion === 'number' ? ` · GGUF version ${summary.ggufVersion}` : ''}
            </div>
            {typeof summary.warning === 'string' && <div style={{ padding: '8px 10px', border: '1px solid var(--vscode-inputValidation-warningBorder, #b89500)', borderRadius: 4, marginBottom: 12 }}>{summary.warning}</div>}
            {typeof summary.note === 'string' && <p style={{ opacity: 0.75 }}>{summary.note}</p>}
            {tensors.length > 0 && (
                <table style={{ borderCollapse: 'collapse', fontFamily: 'var(--vscode-editor-font-family, monospace)', fontSize: 12 }}>
                    <thead>
                        <tr>
                            {['Tensor', 'Type', 'Shape'].map((h) => (
                                <th key={h} style={{ textAlign: 'left', padding: '3px 12px 3px 0', borderBottom: '1px solid var(--vscode-panel-border)' }}>{h}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {tensors.map((t) => (
                            <tr key={t.name}>
                                <td style={{ padding: '2px 12px 2px 0' }}>{t.name}</td>
                                <td style={{ padding: '2px 12px 2px 0', opacity: 0.75 }}>{t.dtype}</td>
                                <td style={{ padding: '2px 12px 2px 0', opacity: 0.75 }}>[{t.shape.join(', ')}]</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {entries.length > 0 && (
                <>
                    <div style={{ margin: '12px 0 4px', fontWeight: 600 }}>{String(summary.entryCount)} entries</div>
                    <pre style={{ margin: 0, fontSize: 12, opacity: 0.8 }}>{entries.join('\n')}</pre>
                </>
            )}
        </div>
    );
};

const BinaryViewer: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const [bytes, setBytes] = useState<Uint8Array | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        fileHead(tab.path, 4096).then(setBytes, (e) => setError(String(e)));
    }, [tab.path]);
    const lines = useMemo(() => {
        if (!bytes) return [];
        const out: string[] = [];
        for (let i = 0; i < bytes.length; i += 16) {
            const chunk = [...bytes.subarray(i, i + 16)];
            const hex = chunk.map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
            const ascii = chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
            out.push(`${i.toString(16).padStart(8, '0')}  ${hex}  ${ascii}`);
        }
        return out;
    }, [bytes]);
    if (error) return <div style={message}>{error}</div>;
    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <div style={bar}>
                <span>Binary file, {formatBytes(tab.viewer!.size)}</span>
                <span style={{ opacity: 0.6 }}>{tab.viewer!.size > 4096 ? 'first 4 KB shown' : ''}</span>
            </div>
            <pre style={{ margin: 0, padding: 12, overflow: 'auto', flex: 1, fontSize: 12, fontFamily: 'var(--vscode-editor-font-family, monospace)' }}>{lines.join('\n')}</pre>
        </div>
    );
};

const FileViewer: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    switch (tab.viewer?.kind) {
        case 'image':
            return <ImageViewer tab={tab} />;
        case 'pdf':
            return <PdfViewer tab={tab} />;
        case 'media':
            return <MediaViewer tab={tab} />;
        case 'table':
            return <TableViewer tab={tab} />;
        case 'model':
            return <ModelViewer tab={tab} />;
        default:
            return <BinaryViewer tab={tab} />;
    }
};

export default FileViewer;
