import React from 'react';
import { useStore } from '../store';
import { SafetySummary } from './extensions/SafetySummary';

/**
 * Asked before installing an extension, like VS Code's publisher trust prompt:
 * for a publisher you have not trusted yet, or whenever the safety check found
 * something to look at (unverified publisher, lookalike name, unsigned…).
 */
export const TrustDialog: React.FC = () => {
    const request = useStore(state => state.extensionTrustRequest);
    const resolve = useStore(state => state.resolveExtensionTrust);
    const [alwaysTrust, setAlwaysTrust] = React.useState(false);

    React.useEffect(() => { setAlwaysTrust(false); }, [request]);

    if (!request) return null;

    const assessment = request.assessment;
    const caution = assessment?.level === 'caution';
    const id = `${request.publisher}.${request.name}`;

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="extension-trust-title"
            style={{
                position: 'fixed',
                inset: 'var(--title-bar-height) 0 0 0',
                background: 'rgba(0, 0, 0, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 11000,
            }}
            onKeyDown={(e) => { if (e.key === 'Escape') resolve(false); }}
        >
            <div style={{
                width: 460,
                maxWidth: '90vw',
                maxHeight: '80vh',
                overflowY: 'auto',
                background: 'var(--vscode-editorWidget-background, var(--vscode-sideBar-background))',
                color: 'var(--vscode-editorWidget-foreground, var(--vscode-foreground))',
                border: '1px solid var(--vscode-widget-border, var(--vscode-panel-border))',
                borderRadius: 6,
                boxShadow: '0 0 8px 2px var(--vscode-widget-shadow, rgba(0,0,0,0.36))',
                padding: 20,
                display: 'flex',
                flexDirection: 'column',
                gap: 16,
                fontSize: 13,
            }}>
                <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                    <i
                        className={`codicon codicon-${caution ? 'warning' : 'shield'}`}
                        style={{
                            fontFamily: 'codicon',
                            fontStyle: 'normal',
                            fontSize: 28,
                            color: caution ? 'var(--vscode-editorWarning-foreground, #cca700)' : 'var(--vscode-textLink-foreground)',
                        }}
                    />
                    <div>
                        <h3 id="extension-trust-title" style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
                            {caution ? `Install ${id}? Check this first` : `Do you trust the publisher “${request.publisher}”?`}
                        </h3>
                        <p style={{ margin: '6px 0 0', opacity: 0.8, lineHeight: 1.45 }}>
                            Extensions run with your permissions and can read your files and run programs.
                            Install <strong>{id}</strong> v{request.version} only if you trust where it comes from.
                        </p>
                    </div>
                </div>

                {assessment && <SafetySummary assessment={assessment} compact />}

                {!caution && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                        <input type="checkbox" checked={alwaysTrust} onChange={(e) => setAlwaysTrust(e.target.checked)} />
                        Always trust extensions from “{request.publisher}” (you are still asked if one looks off)
                    </label>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                        onClick={() => resolve(false)}
                        autoFocus={caution}
                        style={{
                            background: 'var(--vscode-button-secondaryBackground)',
                            color: 'var(--vscode-button-secondaryForeground)',
                            border: '1px solid var(--vscode-button-border, transparent)',
                            padding: '5px 14px',
                            borderRadius: 2,
                            cursor: 'pointer',
                        }}
                    >
                        Cancel
                    </button>
                    <button
                        onClick={() => resolve(true, !caution && alwaysTrust)}
                        autoFocus={!caution}
                        style={{
                            background: 'var(--vscode-button-background)',
                            color: 'var(--vscode-button-foreground)',
                            border: '1px solid var(--vscode-button-border, transparent)',
                            padding: '5px 14px',
                            borderRadius: 2,
                            cursor: 'pointer',
                        }}
                    >
                        {caution ? 'Install Anyway' : 'Trust Publisher & Install'}
                    </button>
                </div>
            </div>
        </div>
    );
};
