// Per-file <picture>/srcset snippet dialog, shown after a successful
// convert — copy-paste blocks referencing whatever formats were produced.

import React, { useState } from 'react';
import { buildPictureSnippet, buildSrcsetLine } from '../../../application/modules/imageOptimizer/service';

export interface SnippetTarget {
    sourcePath: string;
    webpPath?: string;
    avifPath?: string;
    width: number;
}

export interface SnippetsDialogProps {
    targets: SnippetTarget[];
    onClose: () => void;
}

const SnippetsDialog: React.FC<SnippetsDialogProps> = ({ targets, onClose }) => {
    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    const copy = (key: string, text: string) => {
        navigator.clipboard?.writeText(text).then(() => {
            setCopiedKey(key);
            setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1500);
        }).catch(() => {});
    };

    return (
        <div
            style={{
                position: 'absolute',
                inset: 0,
                background: 'rgba(0,0,0,0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 20,
            }}
            onClick={onClose}
        >
            <div
                className="settings-card"
                style={{ width: 640, maxHeight: '80%', overflowY: 'auto', padding: 16, background: 'var(--color-surface)' }}
                onClick={(e) => e.stopPropagation()}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>Snippets</span>
                    <button type="button" className="settings-button" onClick={onClose}>
                        Close
                    </button>
                </div>
                {targets.map((t) => {
                    const picture = buildPictureSnippet(t.sourcePath, { avifPath: t.avifPath, webpPath: t.webpPath });
                    const srcset = buildSrcsetLine(
                        [t.webpPath, t.avifPath].filter((p): p is string => !!p).map((path) => ({ path, width: t.width })),
                    );
                    return (
                        <div key={t.sourcePath} style={{ marginBottom: 16 }}>
                            <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)', marginBottom: 4 }}>{t.sourcePath}</div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                                <span style={{ fontSize: 10, opacity: 0.7 }}>&lt;picture&gt;</span>
                                <button type="button" className="settings-button" onClick={() => copy(`${t.sourcePath}-picture`, picture)}>
                                    {copiedKey === `${t.sourcePath}-picture` ? 'Copied!' : 'Copy'}
                                </button>
                            </div>
                            <textarea
                                readOnly
                                value={picture}
                                rows={4}
                                style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11, resize: 'vertical' }}
                            />
                            {srcset && (
                                <>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, marginBottom: 2 }}>
                                        <span style={{ fontSize: 10, opacity: 0.7 }}>srcset</span>
                                        <button type="button" className="settings-button" onClick={() => copy(`${t.sourcePath}-srcset`, srcset)}>
                                            {copiedKey === `${t.sourcePath}-srcset` ? 'Copied!' : 'Copy'}
                                        </button>
                                    </div>
                                    <textarea
                                        readOnly
                                        value={srcset}
                                        rows={2}
                                        style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 11, resize: 'vertical' }}
                                    />
                                </>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default SnippetsDialog;
