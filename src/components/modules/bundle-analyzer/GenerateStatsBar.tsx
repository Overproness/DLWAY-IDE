// "Generate stats" affordance: runs a webpack profiling build as a module
// job (streamed to a console), or shows a copy-paste Vite/Rollup visualizer
// snippet — we never edit the user's build config silently, per plan 09 §1.

import React, { useState } from 'react';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import { buildWebpackStatsJobSpec, VITE_VISUALIZER_SNIPPET } from '../../../application/modules/bundleAnalyzer/service';
import JobConsole from '../JobConsole';

export interface GenerateStatsBarProps {
    root: string;
    onStatsReady?: () => void;
}

const GenerateStatsBar: React.FC<GenerateStatsBarProps> = ({ root, onStatsReady }) => {
    const [mode, setMode] = useState<'closed' | 'webpack' | 'vite'>('closed');
    const job = useModuleJob('bundle-analyzer');
    const [copied, setCopied] = useState(false);

    const runWebpack = () => {
        setMode('webpack');
        void job.start(buildWebpackStatsJobSpec(root));
    };

    const copySnippet = () => {
        navigator.clipboard?.writeText(VITE_VISUALIZER_SNIPPET).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }).catch(() => {});
    };

    return (
        <div>
            <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="settings-button" onClick={runWebpack}>
                    Generate stats (webpack)
                </button>
                <button type="button" className="settings-button" onClick={() => setMode(mode === 'vite' ? 'closed' : 'vite')}>
                    Vite/Rollup snippet
                </button>
                {mode !== 'closed' && (
                    <button type="button" className="settings-button" onClick={() => setMode('closed')}>
                        Close
                    </button>
                )}
            </div>

            {mode === 'webpack' && (
                <div style={{ marginTop: 8, height: 220, display: 'flex', flexDirection: 'column' }}>
                    <JobConsole state={job.state} lines={job.lines} busy={job.busy} onCancel={job.cancel} />
                    {job.state === 'succeeded' && (
                        <div style={{ marginTop: 6 }}>
                            <button type="button" className="settings-button success" onClick={onStatsReady}>
                                Load dist/stats.json
                            </button>
                        </div>
                    )}
                </div>
            )}

            {mode === 'vite' && (
                <div className="settings-card" style={{ marginTop: 8, padding: 10 }}>
                    <div style={{ fontSize: 11, opacity: 0.8, marginBottom: 6 }}>
                        Add <code>rollup-plugin-visualizer</code> to your Vite/Rollup config, then rebuild and pick the generated{' '}
                        <code>dist/stats.json</code> from the source picker above.
                    </div>
                    <pre
                        style={{
                            fontSize: 11,
                            fontFamily: 'var(--font-mono)',
                            background: 'var(--color-surface-raised)',
                            padding: 8,
                            borderRadius: 'var(--radius-sm)',
                            overflowX: 'auto',
                        }}
                    >
                        {VITE_VISUALIZER_SNIPPET}
                    </pre>
                    <button type="button" className="settings-button" onClick={copySnippet}>
                        {copied ? 'Copied!' : 'Copy snippet'}
                    </button>
                </div>
            )}
        </div>
    );
};

export default GenerateStatsBar;
