import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getCommands } from '../commands';
import {
    getKeymapPreset,
    KEYMAP_PRESETS,
    listKeybindingRows,
    resetUserKeybinding,
    setKeymapPreset,
    setUserKeybinding,
    type KeybindingRow,
    type KeymapPreset,
} from '../application/keybindings/keybindingService';
import { chordFromEvent, formatKeybinding } from '../domain/keybindings/chord';

// ─────────────────────────────────────────────────────────────────────────────
//  KeybindingsPanel — VS Code-style keybindings editor.
//
//  Lists every command with the keys the IDE actually dispatches
//  (application/keybindings/keybindingService.ts). Editing a row records a
//  new key for that command, replacing its default keys; the change applies
//  immediately and is saved in the settings file (keybindings.user).
// ─────────────────────────────────────────────────────────────────────────────

/** A second key pressed this soon after the first makes a two-step chord (Ctrl+K Ctrl+O). */
const CHORD_WINDOW_MS = 1500;

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);

const KeybindingsPanel: React.FC = () => {
    const [rows, setRows] = useState<KeybindingRow[]>([]);
    const [filter, setFilter] = useState('');
    const [editing, setEditing] = useState<string | null>(null);
    const [draftKey, setDraftKey] = useState('');
    const [savingError, setSavingError] = useState<string | null>(null);
    const [preset, setPreset] = useState<KeymapPreset>(() => getKeymapPreset());
    const lastCapture = useRef(0);

    const labels = useMemo(() => new Map(getCommands().map((c) => [c.id, c.label])), [rows]);

    const reload = () => setRows(listKeybindingRows(getCommands().map((c) => c.id)));

    useEffect(() => { reload(); }, []);

    // Keys bound to more than one command, for a conflict marker.
    const conflicts = useMemo(() => {
        const owners = new Map<string, number>();
        for (const row of rows) for (const key of row.keys) owners.set(key, (owners.get(key) ?? 0) + 1);
        return owners;
    }, [rows]);

    const filtered = useMemo(() => {
        const q = filter.trim().toLowerCase();
        if (!q) return rows;
        return rows.filter(r =>
            r.command.toLowerCase().includes(q) ||
            (labels.get(r.command) ?? '').toLowerCase().includes(q) ||
            r.keys.some(k => k.toLowerCase().includes(q)) ||
            (r.when || '').toLowerCase().includes(q)
        );
    }, [rows, filter, labels]);

    const startEdit = (row: KeybindingRow) => {
        setEditing(row.command);
        setDraftKey('');
        setSavingError(null);
    };

    const cancel = () => {
        setEditing(null);
        setDraftKey('');
    };

    const commit = async () => {
        if (!editing) return;
        try {
            const ok = await setUserKeybinding(editing, draftKey);
            if (!ok) {
                setSavingError(`"${draftKey}" is not a key combination the IDE understands.`);
                return;
            }
            cancel();
            reload();
        } catch (e: any) {
            setSavingError(String(e?.message ?? e));
        }
    };

    const choosePreset = async (next: KeymapPreset) => {
        setPreset(next);
        await setKeymapPreset(next);
        reload();
    };

    const reset = async (command: string) => {
        await resetUserKeybinding(command);
        reload();
    };

    // Record the pressed combination. Enter saves, Esc cancels, Backspace clears
    // (saving an empty key unbinds the command).
    const onKeyCapture = (e: React.KeyboardEvent<HTMLInputElement>) => {
        e.preventDefault();
        e.stopPropagation();
        const bare = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
        if (bare && e.key === 'Enter') { void commit(); return; }
        if (bare && e.key === 'Escape') { cancel(); return; }
        if (bare && (e.key === 'Backspace' || e.key === 'Delete')) { setDraftKey(''); return; }

        const chord = chordFromEvent(e.nativeEvent);
        if (!chord) return;
        const now = Date.now();
        const extend = draftKey && !draftKey.includes(' ') && now - lastCapture.current < CHORD_WINDOW_MS;
        lastCapture.current = now;
        setDraftKey(extend ? `${draftKey} ${chord}` : chord);
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ border: '1px solid var(--vscode-panel-border, rgba(255,255,255,0.06))', borderRadius: 4, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>Keymap</div>
                {KEYMAP_PRESETS.map((k) => (
                    <label key={k.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, cursor: 'pointer' }}>
                        <input type="radio" name="keymap-preset" checked={preset === k.id} onChange={() => void choosePreset(k.id)} style={{ marginTop: 2 }} />
                        <span>
                            <strong>{k.label}</strong>{k.id === 'vscode' ? ' (default)' : ''}
                            <span style={{ display: 'block', opacity: 0.65 }}>{k.description}</span>
                        </span>
                    </label>
                ))}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                    type="text"
                    placeholder="Filter by command, key, or when-clause…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    style={input}
                />
                <button onClick={reload} style={btn} title="Reload">
                    <i className="codicon codicon-refresh" style={iconStyle} />
                </button>
            </div>

            <div style={{ border: '1px solid var(--vscode-panel-border, rgba(255,255,255,0.06))', borderRadius: 4, overflow: 'hidden' }}>
                <div style={{ ...row, opacity: 0.55, background: 'rgba(255,255,255,0.03)', fontSize: 10, textTransform: 'uppercase' }}>
                    <div style={COL.command}>Command</div>
                    <div style={COL.key}>Keybinding</div>
                    <div style={COL.when}>When</div>
                    <div style={COL.source}>Source</div>
                    <div style={COL.actions}></div>
                </div>
                {filtered.map((b) => {
                    const isEditing = editing === b.command;
                    const label = labels.get(b.command);
                    return (
                        <div key={b.command} style={row}>
                            <div style={{ ...COL.command, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.command}>
                                {label ?? b.command}
                                {label && <span style={{ opacity: 0.45, marginLeft: 6, fontSize: 11 }}>{b.command}</span>}
                            </div>
                            <div style={COL.key}>
                                {isEditing ? (
                                    <input
                                        autoFocus
                                        readOnly
                                        value={draftKey ? formatKeybinding(draftKey, isMac) : ''}
                                        onKeyDown={onKeyCapture}
                                        placeholder="Press keys… (Enter saves)"
                                        style={inputCompact}
                                    />
                                ) : b.keys.length > 0 ? (
                                    b.keys.map((k) => (
                                        <code key={k} style={kbd} title={(conflicts.get(k) ?? 0) > 1 ? 'Also bound to another command' : undefined}>
                                            {k}
                                            {(conflicts.get(k) ?? 0) > 1 && <i className="codicon codicon-warning" style={{ ...iconStyle, marginLeft: 4, color: '#f59e0b' }} />}
                                        </code>
                                    ))
                                ) : (
                                    <span style={{ opacity: 0.35 }}>—</span>
                                )}
                            </div>
                            <div style={{ ...COL.when, opacity: 0.65, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.when || undefined}>
                                {b.when || '—'}
                            </div>
                            <div style={{ ...COL.source, opacity: 0.55, fontSize: 11 }}>
                                {b.source === 'user' ? 'User' : b.source === 'default' ? 'Default' : ''}
                            </div>
                            <div style={COL.actions}>
                                {isEditing ? (
                                    <>
                                        <button onClick={() => void commit()} style={btnGood} title="Save"><i className="codicon codicon-check" style={iconStyle} /></button>
                                        <button onClick={cancel} style={btn} title="Cancel"><i className="codicon codicon-close" style={iconStyle} /></button>
                                    </>
                                ) : (
                                    <>
                                        {b.source === 'user' && (
                                            <button onClick={() => void reset(b.command)} style={btn} title="Reset to default">
                                                <i className="codicon codicon-discard" style={iconStyle} />
                                            </button>
                                        )}
                                        <button onClick={() => startEdit(b)} style={btn} title="Change keybinding">
                                            <i className="codicon codicon-edit" style={iconStyle} />
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>
                    );
                })}
                {filtered.length === 0 && (
                    <div style={{ padding: 12, fontSize: 12, opacity: 0.5, textAlign: 'center' }}>
                        No keybindings match the filter.
                    </div>
                )}
            </div>

            {savingError && (
                <div style={{ fontSize: 12, color: '#f87171' }}>Save failed: {savingError}</div>
            )}
            <div style={{ fontSize: 11, opacity: 0.55 }}>
                Click the pencil and press the new keys. For a two-step chord such as Ctrl+K Ctrl+O, press the second step right after the first.
                Enter saves, Esc cancels, Backspace clears (saving nothing unbinds the command). Keys handled inside the code editor or the
                terminal (Ctrl+F, Ctrl+C…) are theirs while they have focus.
            </div>
        </div>
    );
};

/** Command gets the room; "when" shrinks first in a narrow Settings pane. */
const COL: Record<'command' | 'key' | 'when' | 'source' | 'actions', React.CSSProperties> = {
    command: { flex: '1 1 220px', minWidth: 160 },
    key: { flex: '0 0 150px', display: 'flex', flexWrap: 'wrap', gap: 4 },
    when: { flex: '0 1 150px', minWidth: 0 },
    source: { flex: '0 0 52px' },
    actions: { flex: '0 0 52px', textAlign: 'right' },
};

const row: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '4px 10px',
    borderBottom: '1px solid var(--vscode-panel-border, rgba(255,255,255,0.04))',
    fontSize: 12,
};

const input: React.CSSProperties = {
    flex: 1,
    background: 'var(--vscode-input-background, rgba(0,0,0,0.2))',
    color: 'inherit',
    border: '1px solid rgba(255,255,255,0.1)',
    padding: '4px 8px',
    borderRadius: 3,
    fontSize: 12,
};

const inputCompact: React.CSSProperties = {
    ...input,
    flex: 'none',
    width: '100%',
    fontFamily: 'var(--font-mono, monospace)',
};

const btn: React.CSSProperties = {
    background: 'transparent',
    border: 'none',
    color: 'inherit',
    cursor: 'pointer',
    padding: 2,
    fontSize: 12,
};

const btnGood: React.CSSProperties = {
    ...btn,
    color: '#22c55e',
};

const kbd: React.CSSProperties = {
    background: 'rgba(255,255,255,0.06)',
    border: '1px solid rgba(255,255,255,0.1)',
    padding: '1px 6px',
    borderRadius: 3,
    fontFamily: 'var(--font-mono, monospace)',
    fontSize: 11,
    marginRight: 4,
    display: 'inline-flex',
    alignItems: 'center',
};

const iconStyle: React.CSSProperties = {
    fontFamily: 'codicon',
    fontStyle: 'normal',
    fontSize: 12,
};

export default KeybindingsPanel;
