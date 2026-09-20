// Read-only generated code: KFP v2 Python / TFX Python / the native run
// manifest, depending on the pipeline's target — transparency + Copy/Write.

import React, { useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import type { PipelineTarget } from '../../../domain/modules/pipelines';

export interface GeneratedCodeViewProps {
    target: PipelineTarget;
    code: string;
    validationErrors: string[];
    onWrite: () => Promise<void>;
    writing: boolean;
}

const GeneratedCodeView: React.FC<GeneratedCodeViewProps> = ({ target, code, validationErrors, onWrite, writing }) => {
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
            {validationErrors.length > 0 && (
                <div style={{ padding: '6px 12px', fontSize: 11, color: '#f87171', borderBottom: '1px solid var(--color-border)' }}>
                    {validationErrors.map((e, i) => (
                        <div key={i}>{e}</div>
                    ))}
                </div>
            )}
            <div style={{ display: 'flex', gap: 8, padding: '6px 12px', alignItems: 'center', borderBottom: '1px solid var(--color-border)' }}>
                <span style={{ fontSize: 11, opacity: 0.7 }}>{target === 'native' ? 'Native run manifest' : `Generated ${target === 'kfp' ? 'KFP v2' : 'TFX'} pipeline`}</span>
                <div style={{ flex: 1 }} />
                <button type="button" className="settings-button" disabled={!code} onClick={copy}>
                    {copied ? 'Copied!' : 'Copy'}
                </button>
                {target !== 'native' && (
                    <button type="button" className="settings-button success" disabled={!code || writing || validationErrors.length > 0} onClick={onWrite}>
                        {writing ? 'Writing…' : 'Write .py'}
                    </button>
                )}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                <MonacoEditor
                    height="100%"
                    language={target === 'native' ? 'plaintext' : 'python'}
                    theme={theme}
                    value={code || '# Fix the validation errors above to see generated code.'}
                    options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12 }}
                />
            </div>
        </div>
    );
};

export default GeneratedCodeView;
