// Run-audit dialog: URL(s), form factor, categories, number of runs
// (median), throttling preset. Shows detected local dev server ports as a
// one-click fill when no URL has been typed yet.

import React, { useState } from 'react';
import type { LhCapabilities } from '../../../domain/modules/lighthouse';
import type { LhRunConfig } from '../../../domain/modules/lighthouse';

export interface RunAuditDialogProps {
    capabilities: LhCapabilities;
    onRun: (config: LhRunConfig) => void;
    onClose: () => void;
}

const ALL_CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo', 'pwa'];

const RunAuditDialog: React.FC<RunAuditDialogProps> = ({ capabilities, onRun, onClose }) => {
    const [url, setUrl] = useState('');
    const [formFactor, setFormFactor] = useState<'mobile' | 'desktop'>('mobile');
    const [categories, setCategories] = useState<Set<string>>(new Set(['performance', 'accessibility', 'best-practices', 'seo']));
    const [numberOfRuns, setNumberOfRuns] = useState(1);
    const [throttling, setThrottling] = useState<'simulate' | 'none'>('simulate');

    const toggleCategory = (c: string) =>
        setCategories((prev) => {
            const next = new Set(prev);
            if (next.has(c)) next.delete(c);
            else next.add(c);
            return next;
        });

    const run = () => {
        if (!url.trim()) return;
        onRun({
            urls: url.split(',').map((u) => u.trim()).filter(Boolean),
            formFactor,
            categories: [...categories],
            numberOfRuns,
            throttling,
        });
    };

    return (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 20 }} onClick={onClose}>
            <div className="settings-card" style={{ width: 440, padding: 16, background: 'var(--color-surface)' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>Run audit</div>

                {!capabilities.tool && <div style={{ fontSize: 11, color: 'var(--color-accent-red)', marginBottom: 8 }}>{capabilities.hint}</div>}
                {capabilities.tool && capabilities.hint && <div style={{ fontSize: 10, opacity: 0.7, marginBottom: 8 }}>{capabilities.hint}</div>}
                {!capabilities.chrome_path && (
                    <div style={{ fontSize: 10, color: 'var(--color-accent-yellow)', marginBottom: 8 }}>
                        Chrome/Edge wasn't detected — Lighthouse needs a Chromium-based browser installed.
                    </div>
                )}

                <label style={{ fontSize: 11, display: 'block', marginBottom: 8 }}>
                    URL(s), comma-separated
                    <input className="settings-input" style={{ width: '100%' }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:5173" />
                </label>

                {capabilities.dev_servers.length > 0 && (
                    <div style={{ fontSize: 10, opacity: 0.7, marginBottom: 8 }}>
                        Detected dev servers:{' '}
                        {capabilities.dev_servers.map((port) => (
                            <button key={port} type="button" className="settings-button" style={{ marginRight: 4 }} onClick={() => setUrl(`http://localhost:${port}`)}>
                                :{port}
                            </button>
                        ))}
                    </div>
                )}

                <div style={{ display: 'flex', gap: 16, marginBottom: 8, fontSize: 11 }}>
                    <label>
                        <input type="radio" checked={formFactor === 'mobile'} onChange={() => setFormFactor('mobile')} /> Mobile
                    </label>
                    <label>
                        <input type="radio" checked={formFactor === 'desktop'} onChange={() => setFormFactor('desktop')} /> Desktop
                    </label>
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 8, fontSize: 11 }}>
                    {ALL_CATEGORIES.map((c) => (
                        <label key={c}>
                            <input type="checkbox" checked={categories.has(c)} onChange={() => toggleCategory(c)} /> {c}
                        </label>
                    ))}
                </div>

                <div style={{ display: 'flex', gap: 16, marginBottom: 12, fontSize: 11 }}>
                    <label>
                        Runs (median)
                        <input className="settings-input" style={{ width: 60, marginLeft: 6 }} type="number" min={1} max={5} value={numberOfRuns} onChange={(e) => setNumberOfRuns(Number(e.target.value) || 1)} />
                    </label>
                    <label>
                        Throttling
                        <select className="settings-select" style={{ marginLeft: 6 }} value={throttling} onChange={(e) => setThrottling(e.target.value as 'simulate' | 'none')}>
                            <option value="simulate">simulate</option>
                            <option value="none">none</option>
                        </select>
                    </label>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="settings-button" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="button" className="settings-button success" disabled={!capabilities.tool || !url.trim()} onClick={run}>
                        Run
                    </button>
                </div>
            </div>
        </div>
    );
};

export default RunAuditDialog;
