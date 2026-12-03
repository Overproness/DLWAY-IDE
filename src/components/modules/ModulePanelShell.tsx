// Shared full-screen overlay chrome for every DLWAY module panel.
// Modeled after the original WorkspaceArchitecturePanel header so every
// module panel (docs, performance, compliance, ai-ml) is pixel-identical.

import React, { useEffect, useRef } from 'react';
import { useStore } from '../../store';

export interface ModulePanelShellProps {
    /** Gates visibility: renders only when activeModulePanel === moduleId. */
    moduleId: string;
    title: string;
    /** codicon name, without the "codicon-" prefix, e.g. "book". */
    codicon: string;
    /** 11px muted text shown next to the title (e.g. "42 pages · 7 tags"). */
    status?: React.ReactNode;
    /** Right-aligned controls rendered before the Close button. */
    actions?: React.ReactNode;
    children: React.ReactNode;
    /** Defaults to setActiveModulePanel(null). */
    onClose?: () => void;
}

const ModulePanelShell: React.FC<ModulePanelShellProps> = ({
    moduleId,
    title,
    codicon,
    status,
    actions,
    children,
    onClose,
}) => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const setActiveModulePanel = useStore((s) => s.setActiveModulePanel);
    const open = activeModulePanel === moduleId;
    const containerRef = useRef<HTMLDivElement>(null);

    const close = onClose ?? (() => setActiveModulePanel(null));

    useEffect(() => {
        if (!open) return;
        containerRef.current?.focus();
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') close();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    if (!open) return null;

    return (
        <div
            ref={containerRef}
            tabIndex={-1}
            role="dialog"
            aria-label={title}
            style={{
                position: 'fixed',
                // Below the title bar, which holds the window controls.
                inset: 'var(--title-bar-height) 0 0 0',
                zIndex: 'var(--z-panel-overlay, 900)' as unknown as number,
                background: 'var(--color-surface, #1e1e1e)',
                display: 'flex',
                flexDirection: 'column',
                outline: 'none',
            }}
        >
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 14px',
                    borderBottom: '1px solid var(--color-border, rgba(255,255,255,0.08))',
                    flexShrink: 0,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <i className={`codicon codicon-${codicon}`} />
                    <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap' }}>{title}</span>
                    {status && (
                        <span style={{ fontSize: 11, opacity: 0.6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {status}
                        </span>
                    )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {actions}
                    <button
                        type="button"
                        className="settings-button"
                        onClick={close}
                        title="Close (Esc)"
                    >
                        <i className="codicon codicon-close" /> Close
                    </button>
                </div>
            </div>

            <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
                {children}
            </div>
        </div>
    );
};

export default ModulePanelShell;

/** Header tab strip shared by module panels with multiple views. */
export const PanelTabs: React.FC<{
    tabs: Array<{ id: string; label: string }>;
    active: string;
    onChange: (id: string) => void;
}> = ({ tabs, active, onChange }) => (
    <div
        style={{
            display: 'flex',
            gap: 2,
            padding: '6px 10px',
            borderBottom: '1px solid var(--color-border, rgba(255,255,255,0.08))',
            flexShrink: 0,
        }}
    >
        {tabs.map((t) => (
            <button
                key={t.id}
                type="button"
                onClick={() => onChange(t.id)}
                className="settings-button"
                style={{
                    background: active === t.id ? 'var(--color-active)' : 'transparent',
                    border: active === t.id ? '1px solid var(--color-border-focus)' : '1px solid transparent',
                }}
            >
                {t.label}
            </button>
        ))}
    </div>
);

/** Centered icon + message + optional CTA, used for empty/unavailable states. */
export const PanelEmptyState: React.FC<{
    codicon: string;
    message: string;
    action?: { label: string; onClick: () => void };
}> = ({ codicon, message, action }) => (
    <div
        style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: 24,
            textAlign: 'center',
        }}
    >
        <i className={`codicon codicon-${codicon}`} style={{ fontSize: 28, opacity: 0.4 }} />
        <div style={{ fontSize: 12, opacity: 0.6, maxWidth: 360 }}>{message}</div>
        {action && (
            <button type="button" className="settings-button success" onClick={action.onClick}>
                {action.label}
            </button>
        )}
    </div>
);

/** Standard red error banner (matches ModuleInstallerPanel's inline error style). */
export const PanelErrorBanner: React.FC<{ message: string }> = ({ message }) => (
    <div
        style={{
            padding: '8px 12px',
            margin: 12,
            borderRadius: 6,
            fontSize: 11,
            background: 'rgba(127,29,29,0.35)',
            border: '1px solid #7f1d1d',
            color: '#fca5a5',
        }}
    >
        {message}
    </div>
);

/** 36px spinner matching the pre-existing Architecture Visualizer loading state. */
export const PanelSpinner: React.FC = () => (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div
            className="spinner"
            style={{
                width: 36,
                height: 36,
                border: '4px solid rgba(255,255,255,0.1)',
                borderTop: '4px solid var(--color-accent, #007acc)',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
            }}
        />
    </div>
);
