// Feature definitions editor: Monaco on feature_repo/*.py with canned
// Entity/FeatureView/Field snippet inserts. Editing is just code editing —
// this view adds structure + save; running `feast apply` happens from the
// panel header.

import React, { useEffect, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import { FEAST_SNIPPETS } from '../../../application/modules/featureStore/service';

export interface DefinitionsViewProps {
    files: string[];
    onRead: (relPath: string) => Promise<string>;
    onSave: (relPath: string, content: string) => Promise<void>;
}

const DefinitionsView: React.FC<DefinitionsViewProps> = ({ files, onRead, onSave }) => {
    const theme = useStore((s) => s.theme);
    const [activeFile, setActiveFile] = useState<string>(files[0] ?? '');
    const [content, setContent] = useState('');
    const [dirty, setDirty] = useState(false);
    const [message, setMessage] = useState('');

    useEffect(() => {
        if (!activeFile && files.length > 0) setActiveFile(files[0]);
    }, [files, activeFile]);

    useEffect(() => {
        if (!activeFile) return;
        onRead(activeFile).then((text) => {
            setContent(text);
            setDirty(false);
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeFile]);

    const save = async () => {
        await onSave(activeFile, content);
        setDirty(false);
        setMessage('Saved.');
        setTimeout(() => setMessage(''), 2000);
    };

    const insertSnippet = (kind: keyof typeof FEAST_SNIPPETS) => {
        setContent((prev) => `${prev}\n${FEAST_SNIPPETS[kind]}`);
        setDirty(true);
    };

    if (files.length === 0) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No .py definition files found in the feature repo yet.</div>;
    }

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 12px', borderBottom: '1px solid var(--color-border)' }}>
                <select className="settings-select" style={{ fontSize: 11 }} value={activeFile} onChange={(e) => setActiveFile(e.target.value)}>
                    {files.map((f) => (
                        <option key={f} value={f}>
                            {f}
                        </option>
                    ))}
                </select>
                <div style={{ flex: 1 }} />
                <span style={{ fontSize: 11, opacity: 0.6 }}>+ snippet</span>
                <button type="button" className="settings-button" onClick={() => insertSnippet('entity')}>
                    Entity
                </button>
                <button type="button" className="settings-button" onClick={() => insertSnippet('featureView')}>
                    FeatureView
                </button>
                <button type="button" className="settings-button" onClick={() => insertSnippet('field')}>
                    Field
                </button>
                <button type="button" className="settings-button success" disabled={!dirty} onClick={save}>
                    Save
                </button>
                {message && <span style={{ fontSize: 11, opacity: 0.8 }}>{message}</span>}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                <MonacoEditor
                    height="100%"
                    language="python"
                    theme={theme}
                    value={content}
                    onChange={(v) => {
                        setContent(v ?? '');
                        setDirty(true);
                    }}
                    options={{ minimap: { enabled: false }, fontSize: 12 }}
                />
            </div>
        </div>
    );
};

export default DefinitionsView;
