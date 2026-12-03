import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    applyColorTheme,
    getCurrentColorThemeId,
    listColorThemes,
    resetColorTheme,
    themeGroupOf,
    type ColorThemeEntry,
    type ThemeGroup,
} from '../application/theme/themeService';

// ─────────────────────────────────────────────────────────────────────────────
//  Color theme picker (Ctrl+K Ctrl+T, the paint can in the activity bar,
//  Settings → Theme). Works like VS Code's: Up/Down previews a theme, Enter
//  keeps it, Esc or clicking outside goes back to the theme you had.
// ─────────────────────────────────────────────────────────────────────────────

export const OPEN_THEME_PICKER_EVENT = 'ide:select-color-theme';

const GROUP_LABELS: Record<ThemeGroup, string> = {
    light: 'light themes',
    dark: 'dark themes',
    hc: 'high contrast themes',
};
const GROUP_ORDER: ThemeGroup[] = ['light', 'dark', 'hc'];
const BROWSE_ID = '__browse__';

type Row = { kind: 'header'; label: string } | { kind: 'theme'; theme: ColorThemeEntry } | { kind: 'browse' };

const ColorThemePicker: React.FC = () => {
    const [open, setOpen] = useState(false);
    const [themes, setThemes] = useState<ColorThemeEntry[]>([]);
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState(0);
    const originalId = useRef<string | null>(null);
    const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onOpen = async () => {
            originalId.current = getCurrentColorThemeId();
            setQuery('');
            setThemes(await listColorThemes());
            setOpen(true);
            setTimeout(() => inputRef.current?.focus(), 30);
        };
        window.addEventListener(OPEN_THEME_PICKER_EVENT, onOpen);
        return () => window.removeEventListener(OPEN_THEME_PICKER_EVENT, onOpen);
    }, []);

    const rows = useMemo<Row[]>(() => {
        const q = query.trim().toLowerCase();
        const matches = themes.filter((t) => !q || t.label.toLowerCase().includes(q) || (t.extensionId || '').toLowerCase().includes(q));
        const out: Row[] = [];
        for (const group of GROUP_ORDER) {
            const inGroup = matches.filter((t) => themeGroupOf(t.type) === group);
            if (inGroup.length === 0) continue;
            out.push({ kind: 'header', label: GROUP_LABELS[group] });
            for (const theme of inGroup) out.push({ kind: 'theme', theme });
        }
        out.push({ kind: 'browse' });
        return out;
    }, [themes, query]);

    const selectable = useMemo(() => rows.map((r, i) => (r.kind === 'header' ? -1 : i)).filter((i) => i >= 0), [rows]);

    // Start on the current theme; after typing, on the first match.
    useEffect(() => {
        if (!open) return;
        const current = rows.findIndex((r) => r.kind === 'theme' && r.theme.id === originalId.current);
        setSelected(!query && current >= 0 ? current : selectable[0] ?? 0);
    }, [open, rows, query, selectable]);

    useEffect(() => {
        listRef.current?.querySelector(`[data-row="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [selected]);

    const rowId = (i: number) => {
        const r = rows[i];
        return r?.kind === 'theme' ? r.theme.id : r?.kind === 'browse' ? BROWSE_ID : null;
    };

    const preview = (i: number) => {
        const id = rowId(i);
        if (!id || id === BROWSE_ID) return;
        if (previewTimer.current) clearTimeout(previewTimer.current);
        previewTimer.current = setTimeout(() => { void applyColorTheme(id, { persist: false }); }, 80);
    };

    const close = () => {
        if (previewTimer.current) clearTimeout(previewTimer.current);
        setOpen(false);
    };

    const cancel = () => {
        close();
        const original = originalId.current;
        if (getCurrentColorThemeId() === original) return;
        if (original) void applyColorTheme(original);
        else resetColorTheme();
    };

    const choose = (i: number) => {
        const id = rowId(i);
        close();
        if (id === BROWSE_ID) {
            const original = originalId.current;
            if (original) void applyColorTheme(original);
            else resetColorTheme();
            import('../application/extensions/openExtensionsSearch').then((m) => m.openExtensionsSearch('@category:themes'));
            return;
        }
        if (id) void applyColorTheme(id);
    };

    const move = (delta: number) => {
        const pos = selectable.indexOf(selected);
        const next = selectable[Math.max(0, Math.min(selectable.length - 1, pos + delta))];
        if (next === undefined) return;
        setSelected(next);
        preview(next);
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
        else if (e.key === 'PageDown') { e.preventDefault(); move(10); }
        else if (e.key === 'PageUp') { e.preventDefault(); move(-10); }
        else if (e.key === 'Enter') { e.preventDefault(); choose(selected); }
        else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    };

    if (!open) return null;

    return (
        <>
            <div style={{ position: 'fixed', inset: 'var(--title-bar-height) 0 0 0', zIndex: 9999 }} onClick={cancel} />
            <div
                role="dialog"
                aria-label="Select Color Theme"
                style={{
                    position: 'fixed',
                    top: 'calc(var(--title-bar-height, 30px) + 8px)',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    width: 'min(600px, 90vw)',
                    background: 'var(--vscode-quickInput-background, var(--vscode-editorWidget-background, #252526))',
                    color: 'var(--vscode-quickInput-foreground, var(--vscode-foreground))',
                    border: '1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent))',
                    borderRadius: 6,
                    boxShadow: '0 0 8px 2px var(--vscode-widget-shadow, rgba(0,0,0,0.36))',
                    zIndex: 10000,
                    display: 'flex',
                    flexDirection: 'column',
                    maxHeight: '60vh',
                    overflow: 'hidden',
                }}
                onKeyDown={onKeyDown}
            >
                <div style={{ padding: 6 }}>
                    <input
                        ref={inputRef}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Select Color Theme (Up/Down Keys to Preview)"
                        aria-label="Select Color Theme"
                        style={{
                            width: '100%',
                            boxSizing: 'border-box',
                            padding: '4px 6px',
                            fontSize: 13,
                            background: 'var(--vscode-input-background)',
                            color: 'var(--vscode-input-foreground)',
                            border: '1px solid var(--vscode-focusBorder)',
                            borderRadius: 2,
                            outline: 'none',
                        }}
                    />
                </div>
                <div ref={listRef} role="listbox" style={{ overflowY: 'auto', paddingBottom: 6 }}>
                    {rows.map((row, i) => {
                        if (row.kind === 'header') {
                            return (
                                <div key={`h-${row.label}`} style={{
                                    padding: '6px 11px 2px',
                                    fontSize: 11,
                                    color: 'var(--vscode-pickerGroup-foreground, var(--vscode-textLink-foreground))',
                                    borderTop: i > 0 ? '1px solid var(--vscode-pickerGroup-border, var(--vscode-panel-border))' : undefined,
                                    marginTop: i > 0 ? 4 : 0,
                                }}>
                                    {row.label}
                                </div>
                            );
                        }
                        const active = i === selected;
                        const isCurrent = row.kind === 'theme' && row.theme.id === originalId.current;
                        return (
                            <div
                                key={row.kind === 'theme' ? row.theme.id : BROWSE_ID}
                                data-row={i}
                                role="option"
                                aria-selected={active}
                                onMouseMove={() => { if (!active) setSelected(i); }}
                                onClick={() => choose(i)}
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    padding: '3px 11px',
                                    fontSize: 13,
                                    lineHeight: '20px',
                                    cursor: 'pointer',
                                    background: active ? 'var(--vscode-quickInputList-focusBackground, var(--vscode-list-activeSelectionBackground))' : undefined,
                                    color: active ? 'var(--vscode-quickInputList-focusForeground, var(--vscode-list-activeSelectionForeground))' : undefined,
                                    borderTop: row.kind === 'browse' ? '1px solid var(--vscode-pickerGroup-border, var(--vscode-panel-border))' : undefined,
                                    marginTop: row.kind === 'browse' ? 4 : 0,
                                }}
                            >
                                {row.kind === 'theme' ? (
                                    <>
                                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.theme.label}</span>
                                        {row.theme.extensionId && <span style={{ opacity: 0.6, fontSize: 12 }}>{row.theme.extensionId}</span>}
                                        {isCurrent && <i className="codicon codicon-check" style={{ fontFamily: 'codicon', fontStyle: 'normal' }} />}
                                    </>
                                ) : (
                                    <>
                                        <i className="codicon codicon-extensions" style={{ fontFamily: 'codicon', fontStyle: 'normal' }} />
                                        <span>Browse Additional Color Themes...</span>
                                    </>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>
        </>
    );
};

export default ColorThemePicker;
