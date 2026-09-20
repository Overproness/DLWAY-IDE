// Deploy tab: Dockerfile + docker-compose.yml preview, diff-write to
// deploy/serving/.

import React, { useMemo, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import type { ServerKind } from '../../../domain/modules/serving';
import { generateDockerCompose, generateNativeDockerfile, generateTorchserveDockerfile } from '../../../application/modules/serving/service';

export interface DeployViewProps {
    server: ServerKind;
    port: number;
    serviceName: string;
    onWrite: (files: Array<{ path: string; content: string }>) => Promise<void>;
}

const DeployView: React.FC<DeployViewProps> = ({ server, port, serviceName, onWrite }) => {
    const theme = useStore((s) => s.theme);
    const [tab, setTab] = useState<'dockerfile' | 'compose'>('dockerfile');
    const [writing, setWriting] = useState(false);
    const [message, setMessage] = useState('');

    const dockerfile = useMemo(() => (server === 'torchserve' ? generateTorchserveDockerfile(port, port + 1) : generateNativeDockerfile(port)), [server, port]);
    const compose = useMemo(() => generateDockerCompose(serviceName || 'model-serving', port), [serviceName, port]);
    const content = tab === 'dockerfile' ? dockerfile : compose;

    if (server === 'tfserving') {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>TF Serving deploy artifacts aren't generated here — use the standard tensorflow/serving Docker image with your own SavedModel.</div>;
    }

    const write = async () => {
        setWriting(true);
        try {
            await onWrite([
                { path: 'Dockerfile', content: dockerfile },
                { path: 'docker-compose.yml', content: compose },
            ]);
            setMessage('Written to deploy/serving/.');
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
                <button type="button" className="settings-button" style={{ background: tab === 'dockerfile' ? 'var(--color-active)' : undefined }} onClick={() => setTab('dockerfile')}>
                    Dockerfile
                </button>
                <button type="button" className="settings-button" style={{ background: tab === 'compose' ? 'var(--color-active)' : undefined }} onClick={() => setTab('compose')}>
                    docker-compose.yml
                </button>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                <MonacoEditor height="100%" language={tab === 'compose' ? 'yaml' : 'dockerfile'} theme={theme} value={content} options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12 }} />
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 12px', borderTop: '1px solid var(--color-border)' }}>
                <button type="button" className="settings-button success" disabled={writing} onClick={write}>
                    {writing ? 'Writing…' : 'Write files…'}
                </button>
                {message && <span style={{ fontSize: 11, opacity: 0.8 }}>{message}</span>}
            </div>
        </div>
    );
};

export default DeployView;
