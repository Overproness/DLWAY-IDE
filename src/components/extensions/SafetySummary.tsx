import React from 'react';
import type { SafetyAssessment } from '../../domain/extensions/extensionSafety';

const LEVEL: Record<SafetyAssessment['level'], { icon: string; label: string; color: string }> = {
    trusted: { icon: 'verified-filled', label: 'No concerns found', color: 'var(--vscode-extensionIcon-verifiedForeground, var(--vscode-textLink-foreground))' },
    caution: { icon: 'warning', label: 'Check before installing', color: 'var(--vscode-editorWarning-foreground, #cca700)' },
    blocked: { icon: 'error', label: 'Blocked', color: 'var(--vscode-errorForeground, #f48771)' },
};

const icon: React.CSSProperties = { fontFamily: 'codicon', fontStyle: 'normal', fontSize: 14, flexShrink: 0, marginTop: 1 };

/** Safety signals for an extension: what checks out and what to look at. */
export const SafetySummary: React.FC<{ assessment: SafetyAssessment; compact?: boolean }> = ({ assessment, compact }) => {
    const level = LEVEL[assessment.level];
    return (
        <div
            style={{
                padding: compact ? 0 : 16,
                marginBottom: compact ? 0 : 16,
                background: compact ? undefined : 'var(--vscode-editor-background)',
                border: compact ? undefined : '1px solid var(--vscode-widget-border, rgba(128,128,128,0.1))',
                borderRadius: 4,
                fontSize: 12,
                lineHeight: 1.45,
            }}
        >
            {!compact && (
                <h4 style={{ marginTop: 0, fontSize: 10, textTransform: 'uppercase', opacity: 0.6, fontWeight: 700, marginBottom: 12 }}>Security</h4>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, color: level.color, marginBottom: 8 }}>
                <i className={`codicon codicon-${level.icon}`} style={icon} />
                {level.label}
            </div>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {assessment.warnings.map((w) => (
                    <li key={w} style={{ display: 'flex', gap: 6 }}>
                        <i className="codicon codicon-warning" style={{ ...icon, fontSize: 12, color: LEVEL[assessment.level === 'blocked' ? 'blocked' : 'caution'].color }} />
                        <span>{w}</span>
                    </li>
                ))}
                {assessment.assurances.map((a) => (
                    <li key={a} style={{ display: 'flex', gap: 6, opacity: 0.85 }}>
                        <i className="codicon codicon-check" style={{ ...icon, fontSize: 12, color: LEVEL.trusted.color }} />
                        <span style={{ wordBreak: 'break-word' }}>{a}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
};
