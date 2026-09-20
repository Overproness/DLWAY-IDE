// Raw console: a guarded command line for read-only diagnostics (INFO,
// DBSIZE, SCAN, TYPE, TTL, MEMORY USAGE, OBJECT, LATENCY, SLOWLOG GET,
// CONFIG GET). Blocked commands are disabled client-side before the
// round-trip via isRawCommandAllowed, then re-checked on the backend.

import React, { useState } from 'react';
import { cachingTesterRepository } from '../../../infrastructure/modules/cachingTester';
import { isRawCommandAllowed } from '../../../application/modules/cachingTester/service';

export interface RawConsoleProps {
    connId: string;
}

interface HistoryEntry {
    command: string;
    output: string;
    error?: boolean;
}

const RawConsole: React.FC<RawConsoleProps> = ({ connId }) => {
    const [input, setInput] = useState('');
    const [history, setHistory] = useState<HistoryEntry[]>([]);
    const [running, setRunning] = useState(false);

    const argv = input.trim().split(/\s+/).filter(Boolean);
    const allowed = argv.length > 0 && isRawCommandAllowed(argv);

    const run = async () => {
        if (!allowed) return;
        setRunning(true);
        try {
            const output = await cachingTesterRepository.raw(connId, argv);
            setHistory((prev) => [...prev, { command: input, output }]);
        } catch (e) {
            setHistory((prev) => [...prev, { command: input, output: String(e), error: true }]);
        } finally {
            setRunning(false);
            setInput('');
        }
    };

    return (
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
            <div style={{ fontSize: 10, opacity: 0.6 }}>
                Read-only diagnostics only — INFO, DBSIZE, SCAN, TYPE, TTL, MEMORY USAGE, OBJECT, LATENCY, SLOWLOG GET, CONFIG GET. Writes are blocked.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
                <input
                    className="settings-input"
                    style={{ flex: 1, fontFamily: 'var(--font-mono)' }}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && allowed && !running) void run();
                    }}
                    placeholder="INFO server"
                />
                <button type="button" className="settings-button" disabled={!allowed || running} onClick={run}>
                    Run
                </button>
            </div>
            {argv.length > 0 && !allowed && <div style={{ fontSize: 10, color: 'var(--color-accent-yellow)' }}>Command not allowed in the Raw console.</div>}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', fontFamily: 'var(--font-mono)', fontSize: 11, background: 'var(--color-surface-raised)', borderRadius: 'var(--radius-md)', padding: 8 }}>
                {history.map((h, i) => (
                    <div key={i} style={{ marginBottom: 8 }}>
                        <div style={{ opacity: 0.6 }}>$ {h.command}</div>
                        <div style={{ whiteSpace: 'pre-wrap', color: h.error ? 'var(--color-accent-red)' : undefined }}>{h.output}</div>
                    </div>
                ))}
                {history.length === 0 && <div style={{ opacity: 0.4 }}>No commands run yet.</div>}
            </div>
        </div>
    );
};

export default RawConsole;
