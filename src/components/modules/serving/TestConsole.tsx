// Request console: raw-JSON input (schema derivation from a torch
// checkpoint isn't possible from Rust/TS — see service.ts's module doc) +
// Send, plus a small batch load test.

import React, { useState } from 'react';
import type { LoadResult, ServeTestResult } from '../../../domain/modules/serving';

export interface TestConsoleProps {
    disabled: boolean;
    onSend: (input: unknown) => Promise<ServeTestResult>;
    onLoad: (input: unknown, n: number, concurrency: number) => Promise<LoadResult>;
}

const TestConsole: React.FC<TestConsoleProps> = ({ disabled, onSend, onLoad }) => {
    const [inputText, setInputText] = useState('{\n  "inputs": [[]]\n}');
    const [result, setResult] = useState<ServeTestResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);

    const [n, setN] = useState(100);
    const [concurrency, setConcurrency] = useState(8);
    const [loadResult, setLoadResult] = useState<LoadResult | null>(null);
    const [loadBusy, setLoadBusy] = useState(false);

    const parsedInput = (): unknown | null => {
        try {
            return JSON.parse(inputText);
        } catch {
            setError('Input is not valid JSON.');
            return null;
        }
    };

    const send = async () => {
        const input = parsedInput();
        if (input === null) return;
        setError(null);
        setSending(true);
        try {
            setResult(await onSend(input));
        } catch (e) {
            setError(String(e));
        } finally {
            setSending(false);
        }
    };

    const runLoad = async () => {
        const input = parsedInput();
        if (input === null) return;
        setError(null);
        setLoadBusy(true);
        try {
            setLoadResult(await onLoad(input, n, concurrency));
        } catch (e) {
            setError(String(e));
        } finally {
            setLoadBusy(false);
        }
    };

    return (
        <div style={{ padding: 12, fontSize: 12, height: '100%', overflowY: 'auto' }}>
            {disabled && <div style={{ marginBottom: 12, opacity: 0.6 }}>Start a server in the Endpoints tab to test it.</div>}
            <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 4 }}>Request input (JSON)</div>
            <textarea
                className="settings-input"
                style={{ width: '100%', height: 100, fontFamily: 'var(--font-mono)', fontSize: 11 }}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
            />
            <div style={{ marginTop: 8 }}>
                <button type="button" className="settings-button success" disabled={disabled || sending} onClick={send}>
                    {sending ? 'Sending…' : 'Send'}
                </button>
            </div>
            {error && <div style={{ color: '#f87171', marginTop: 8 }}>{error}</div>}
            {result && (
                <div style={{ marginTop: 8 }}>
                    <div style={{ opacity: 0.6, fontSize: 10, textTransform: 'uppercase', marginBottom: 4 }}>
                        Response ({result.status}) · {result.latencyMs.toFixed(1)}ms
                    </div>
                    <pre style={{ background: 'var(--color-surface-raised)', padding: 8, borderRadius: 4, overflowX: 'auto' }}>{JSON.stringify(result.prediction, null, 2)}</pre>
                </div>
            )}

            <div style={{ marginTop: 24, borderTop: '1px solid var(--color-border)', paddingTop: 12 }}>
                <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Batch load test</div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <label>
                        <span style={{ opacity: 0.6, marginRight: 4 }}>Requests</span>
                        <input type="number" className="settings-input" style={{ width: 80, fontSize: 11 }} value={n} onChange={(e) => setN(Number(e.target.value))} />
                    </label>
                    <label>
                        <span style={{ opacity: 0.6, marginRight: 4 }}>Concurrency</span>
                        <input type="number" className="settings-input" style={{ width: 70, fontSize: 11 }} value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))} />
                    </label>
                    <button type="button" className="settings-button" disabled={disabled || loadBusy} onClick={runLoad}>
                        {loadBusy ? 'Running…' : 'Run'}
                    </button>
                </div>
                {loadResult && (
                    <div style={{ marginTop: 8, opacity: 0.85 }}>
                        throughput {loadResult.throughput.toFixed(1)}/s · p50 {loadResult.p50.toFixed(1)}ms · p95 {loadResult.p95.toFixed(1)}ms
                        {loadResult.errors > 0 && <span style={{ color: '#f87171' }}> · {loadResult.errors} errors</span>}
                    </div>
                )}
            </div>
        </div>
    );
};

export default TestConsole;
