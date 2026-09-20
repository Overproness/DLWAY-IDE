// Generate tab: per-target read-only preview (Monaco) + Copy + Write files
// (diff-previewed, workspace-confined — cdn_write_files enforces the guard;
// this view just lists what will be written and asks for confirmation).

import React, { useMemo, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import type { CachePolicy, GeneratedFile } from '../../../domain/modules/cdnConfigurator';
import { toHeaders, toCloudflareTransform, toVcl, toVercelJson } from '../../../application/modules/cdnConfigurator/service';

export interface GenerateViewProps {
    policy: CachePolicy;
    onWrite: (files: GeneratedFile[]) => Promise<void>;
    writeDisabledReason?: string;
}

type TabId = 'headers' | 'cloudflare' | 'vcl' | 'vercel';

const TABS: Array<{ id: TabId; label: string; path: string; language: string }> = [
    { id: 'headers', label: '_headers', path: 'public/_headers', language: 'plaintext' },
    { id: 'cloudflare', label: 'Transform Rules JSON', path: 'cloudflare/transform-rules.json', language: 'json' },
    { id: 'vcl', label: 'VCL', path: 'fastly/main.vcl', language: 'plaintext' },
    { id: 'vercel', label: 'vercel.json', path: 'vercel.json', language: 'json' },
];

const GenerateView: React.FC<GenerateViewProps> = ({ policy, onWrite, writeDisabledReason }) => {
    const theme = useStore((s) => s.theme);
    const [tab, setTab] = useState<TabId>('headers');
    const [writing, setWriting] = useState(false);
    const [message, setMessage] = useState('');

    const outputs = useMemo(
        () => ({
            headers: toHeaders(policy),
            cloudflare: toCloudflareTransform(policy),
            vcl: toVcl(policy),
            vercel: toVercelJson(policy),
        }),
        [policy],
    );

    const activeTab = TABS.find((t) => t.id === tab)!;
    const content = outputs[tab];

    const copy = () => {
        navigator.clipboard?.writeText(content).then(() => {
            setMessage('Copied!');
            setTimeout(() => setMessage(''), 1500);
        }).catch(() => {});
    };

    const write = async () => {
        setWriting(true);
        try {
            await onWrite([{ target: tab === 'headers' ? 'headers' : tab === 'cloudflare' ? 'cloudflare' : tab === 'vcl' ? 'fastly' : 'vercel', path: activeTab.path, content, language: activeTab.language }]);
            setMessage(`Wrote ${activeTab.path}`);
        } catch (e) {
            setMessage(String(e));
        } finally {
            setWriting(false);
            setTimeout(() => setMessage(''), 3000);
        }
    };

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', gap: 4, padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
                {TABS.map((t) => (
                    <button
                        key={t.id}
                        type="button"
                        className="settings-button"
                        style={{ background: tab === t.id ? 'var(--color-active)' : undefined }}
                        onClick={() => setTab(t.id)}
                    >
                        {t.label}
                    </button>
                ))}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                <MonacoEditor height="100%" language={activeTab.language} theme={theme} value={content} options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12 }} />
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 12px', borderTop: '1px solid var(--color-border)' }}>
                <button type="button" className="settings-button" onClick={copy}>
                    Copy
                </button>
                <button type="button" className="settings-button success" disabled={writing || !!writeDisabledReason} title={writeDisabledReason} onClick={write}>
                    {writing ? 'Writing…' : `Write ${activeTab.path}`}
                </button>
                {message && <span style={{ fontSize: 11, opacity: 0.8 }}>{message}</span>}
            </div>
        </div>
    );
};

export default GenerateView;
