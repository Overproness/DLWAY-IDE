// Read-only generated-code preview (bottom strip) + Copy / Write .py.

import React, { useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';

export interface CodePreviewProps {
    code: string | null;
    error?: string;
    onWrite: () => Promise<void>;
    writing: boolean;
    writeMessage?: string;
}

const CodePreview: React.FC<CodePreviewProps> = ({ code, error, onWrite, writing, writeMessage }) => {
    const theme = useStore((s) => s.theme);
    const [copied, setCopied] = useState(false);

    const copy = () => {
        if (!code) return;
        navigator.clipboard?.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        }).catch(() => {});
    };

    return (
        <div style={{ height: 180, flexShrink: 0, display: 'flex', flexDirection: 'column', borderTop: '1px solid var(--color-border, rgba(255,255,255,0.08))' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 12px', flexShrink: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.7 }}>Generated code</span>
                <div style={{ flex: 1 }} />
                <button type="button" className="settings-button" disabled={!code} onClick={copy}>
                    {copied ? 'Copied!' : 'Copy'}
                </button>
                <button type="button" className="settings-button success" disabled={!code || writing} onClick={onWrite}>
                    {writing ? 'Writing…' : 'Write .py'}
                </button>
                {writeMessage && <span style={{ fontSize: 11, opacity: 0.8 }}>{writeMessage}</span>}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                {code ? (
                    <MonacoEditor
                        height="100%"
                        language="python"
                        theme={theme}
                        value={code}
                        options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12 }}
                    />
                ) : (
                    <div style={{ padding: 12, fontSize: 11, opacity: 0.5 }}>{error ?? 'Fix the shape errors above to generate code.'}</div>
                )}
            </div>
        </div>
    );
};

export default CodePreview;
