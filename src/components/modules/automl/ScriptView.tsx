// Reproducible script preview — the exact CLI invocation for native
// (nothing new to generate, it's ML Studio's own real `ml_toolkit.py hpo`),
// or the generated Python for FLAML/auto-sklearn/H2O — with copy.

import React, { useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import type { AutoMlEngine } from '../../../domain/modules/automl';

export interface ScriptViewProps {
    engine: AutoMlEngine;
    code: string;
}

const ScriptView: React.FC<ScriptViewProps> = ({ engine, code }) => {
    const theme = useStore((s) => s.theme);
    const [copied, setCopied] = useState(false);

    const copy = () => {
        navigator.clipboard?.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        }).catch(() => {});
    };

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', gap: 8, padding: '6px 12px', alignItems: 'center', borderBottom: '1px solid var(--color-border)' }}>
                <span style={{ fontSize: 11, opacity: 0.7 }}>{engine === 'native' ? 'Equivalent CLI invocation (no new file generated)' : 'Generated search script'}</span>
                <div style={{ flex: 1 }} />
                <button type="button" className="settings-button" disabled={!code} onClick={copy}>
                    {copied ? 'Copied!' : 'Copy'}
                </button>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                <MonacoEditor height="100%" language={engine === 'native' ? 'shell' : 'python'} theme={theme} value={code || '# Run a search to see its script here.'} options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12 }} />
            </div>
        </div>
    );
};

export default ScriptView;
