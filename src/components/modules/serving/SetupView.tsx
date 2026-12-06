// Setup tab: pick model source + server kind, preview generated files,
// Package. Server options are gated by both real tool detection
// (capabilities) and the server/model compatibility matrix.

import React, { useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import type { ModelSource, ServerKind, ServingCapabilities } from '../../../domain/modules/serving';
import type { PortableRun } from '../../../domain/modules/portable';
import { isServerCompatible } from '../../../application/modules/serving/service';
import { PythonNote } from '../PythonNote';

export interface SetupViewProps {
    capabilities: ServingCapabilities | null;
    /** Model Builder runs with an ONNX model. */
    runs: PortableRun[];
    name: string;
    onNameChange: (v: string) => void;
    modelSource: ModelSource;
    onModelSourceChange: (v: ModelSource) => void;
    modelRef: string;
    onModelRefChange: (v: string) => void;
    server: ServerKind;
    onServerChange: (v: ServerKind) => void;
    port: number;
    onPortChange: (v: number) => void;
    previewFiles: Record<string, string>;
    onPackage: () => void;
    packaging: boolean;
    packageMessage?: string;
}

const SERVER_OPTIONS: Array<{ id: ServerKind; label: string }> = [
    { id: 'native', label: 'Native (ONNX Runtime, stdlib http.server)' },
    { id: 'torchserve', label: 'TorchServe' },
    { id: 'tfserving', label: 'TF Serving' },
];

const SetupView: React.FC<SetupViewProps> = ({
    capabilities,
    runs,
    name,
    onNameChange,
    modelSource,
    onModelSourceChange,
    modelRef,
    onModelRefChange,
    server,
    onServerChange,
    port,
    onPortChange,
    previewFiles,
    onPackage,
    packaging,
    packageMessage,
}) => {
    const theme = useStore((s) => s.theme);
    const fileNames = Object.keys(previewFiles);
    const [activeFile, setActiveFile] = useState(fileNames[0] ?? '');
    const shownFile = fileNames.includes(activeFile) ? activeFile : fileNames[0];

    const serverAvailable = (kind: ServerKind): { ok: boolean; reason?: string } => {
        if (!isServerCompatible(kind, modelSource, modelRef)) {
            return {
                ok: false,
                reason: kind === 'tfserving' ? 'A Model Builder run gives an ONNX model, not a TensorFlow SavedModel.' : 'This server answers with an ONNX model: name an .onnx file.',
            };
        }
        if (kind === 'torchserve' && capabilities && (!capabilities.torchserve || !capabilities.java)) {
            return { ok: false, reason: 'torch-model-archiver/torchserve and Java are required.' };
        }
        if (kind === 'native' && capabilities && !capabilities.python) {
            return { ok: false, reason: 'Python 3 is required.' };
        }
        return { ok: true };
    };

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ padding: 12, overflowY: 'auto', flexShrink: 0, maxHeight: '55%' }}>
                {capabilities && <div style={{ marginBottom: 8 }}><PythonNote path={capabilities.pythonExecutable} /></div>}
                <div style={{ display: 'flex', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
                    <label style={{ fontSize: 11 }}>
                        <div style={{ opacity: 0.6, marginBottom: 4 }}>Setup name</div>
                        <input className="settings-input" style={{ fontSize: 12, width: 160 }} value={name} onChange={(e) => onNameChange(e.target.value)} />
                    </label>
                    <label style={{ fontSize: 11 }}>
                        <div style={{ opacity: 0.6, marginBottom: 4 }}>Port</div>
                        <input type="number" className="settings-input" style={{ fontSize: 12, width: 90 }} value={port} onChange={(e) => onPortChange(Number(e.target.value))} />
                    </label>
                </div>

                <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 4 }}>Model</div>
                    <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 6, fontSize: 12 }}>
                        <label>
                            <input type="radio" checked={modelSource === 'model-builder'} onChange={() => onModelSourceChange('model-builder')} /> Model Builder run
                        </label>
                        <label>
                            <input type="radio" checked={modelSource === 'file'} onChange={() => onModelSourceChange('file')} /> File path
                        </label>
                    </div>
                    {modelSource === 'model-builder' ? (
                        <>
                            <select className="settings-select" style={{ fontSize: 12, width: 260 }} value={modelRef} onChange={(e) => onModelRefChange(e.target.value)}>
                                <option value="">Select a run…</option>
                                {runs.map((r) => (
                                    <option key={r.id} value={r.id}>
                                        {r.id} {r.valAccuracy !== null ? `(val acc ${r.valAccuracy.toFixed(3)})` : r.accuracy !== null ? `(acc ${r.accuracy.toFixed(3)})` : ''}
                                    </option>
                                ))}
                            </select>
                            {runs.length === 0 && (
                                <div style={{ fontSize: 11, opacity: 0.6, marginTop: 4 }}>
                                    No Model Builder run with an ONNX model yet. Train with PyTorch in the Model Builder; the run writes model.onnx when the onnx package is in its Python.
                                </div>
                            )}
                        </>
                    ) : (
                        <input
                            className="settings-input"
                            style={{ fontSize: 12, width: 320 }}
                            placeholder="workspace-relative path to an .onnx file (a SavedModel for TF Serving)"
                            value={modelRef}
                            onChange={(e) => onModelRefChange(e.target.value)}
                        />
                    )}
                </div>

                <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 4 }}>Server</div>
                    <div style={{ display: 'flex', gap: 14, fontSize: 12 }}>
                        {SERVER_OPTIONS.map((opt) => {
                            const availability = serverAvailable(opt.id);
                            return (
                                <label key={opt.id} title={availability.reason} style={{ opacity: availability.ok ? 1 : 0.4 }}>
                                    <input type="radio" checked={server === opt.id} disabled={!availability.ok} onChange={() => onServerChange(opt.id)} /> {opt.label}
                                </label>
                            );
                        })}
                    </div>
                </div>

                <button type="button" className="settings-button success" disabled={packaging || !modelRef} onClick={onPackage}>
                    {packaging ? 'Packaging…' : 'Package'}
                </button>
                {packageMessage && <span style={{ marginLeft: 8, fontSize: 11, opacity: 0.8 }}>{packageMessage}</span>}
            </div>

            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', borderTop: '1px solid var(--color-border)' }}>
                <div style={{ display: 'flex', gap: 4, padding: '4px 12px' }}>
                    {fileNames.map((f) => (
                        <button key={f} type="button" className="settings-button" style={{ background: f === shownFile ? 'var(--color-active)' : undefined }} onClick={() => setActiveFile(f)}>
                            {f}
                        </button>
                    ))}
                </div>
                <div style={{ flex: 1, minHeight: 0 }}>
                    {shownFile ? (
                        <MonacoEditor height="100%" language="python" theme={theme} value={previewFiles[shownFile]} options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12 }} />
                    ) : (
                        <div style={{ padding: 12, fontSize: 11, opacity: 0.5 }}>Pick a model and server to preview the generated files.</div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default SetupView;
