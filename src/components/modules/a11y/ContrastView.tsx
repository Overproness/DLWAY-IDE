// Contrast tab: visual swatch pairs with ratio, AA/AAA pass chips, and a
// CVD simulation toggle (see plan §3 "CONTRAST: swatch pairs list · ratio
// · AA/AAA pass · [simulate deuteranopia]").

import React, { useState } from 'react';
import type { ContrastPair } from '../../../domain/modules/a11y';
import { a11yRepository } from '../../../infrastructure/modules/a11y';
import type { CvdType } from '../../../application/modules/a11y/service';
import CvdSwatch from './CvdSwatch';

const AA_THRESHOLD = 4.5;
const AAA_THRESHOLD = 7.0;

export interface ContrastViewProps {
    pairs: ContrastPair[];
}

const CVD_OPTIONS: { id: CvdType; label: string }[] = [
    { id: 'none', label: 'Normal vision' },
    { id: 'protanopia', label: 'Protanopia' },
    { id: 'deuteranopia', label: 'Deuteranopia' },
    { id: 'tritanopia', label: 'Tritanopia' },
];

const ContrastView: React.FC<ContrastViewProps> = ({ pairs }) => {
    const [cvd, setCvd] = useState<CvdType>('none');
    const [manualFg, setManualFg] = useState('#767676');
    const [manualBg, setManualBg] = useState('#ffffff');
    const [manualRatio, setManualRatio] = useState<number | null>(null);
    const [manualError, setManualError] = useState<string | null>(null);

    const checkManual = () => {
        setManualError(null);
        a11yRepository
            .contrastCheck(manualFg, manualBg)
            .then(setManualRatio)
            .catch((e) => setManualError(String(e)));
    };

    const failing = pairs.filter((p) => !p.pass_aa).length;

    return (
        <div style={{ padding: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', marginBottom: 12, border: '1px solid var(--color-border)', borderRadius: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 600 }}>Check two colors:</span>
                <input className="settings-input" style={{ width: 90, fontSize: 11 }} value={manualFg} onChange={(e) => setManualFg(e.target.value)} placeholder="#767676" />
                <span style={{ fontSize: 11, opacity: 0.6 }}>on</span>
                <input className="settings-input" style={{ width: 90, fontSize: 11 }} value={manualBg} onChange={(e) => setManualBg(e.target.value)} placeholder="#ffffff" />
                <button type="button" className="settings-button" onClick={checkManual}>
                    Check
                </button>
                {manualRatio != null && !manualError && (
                    <>
                        <CvdSwatch fg={manualFg} bg={manualBg} cvd={cvd} size={20} />
                        <span style={{ fontSize: 12, fontWeight: 600 }}>{manualRatio.toFixed(2)}:1</span>
                        <span style={{ fontSize: 10, opacity: 0.7 }}>
                            AA {manualRatio >= AA_THRESHOLD ? 'pass' : 'fail'} · AAA {manualRatio >= AAA_THRESHOLD ? 'pass' : 'fail'}
                        </span>
                    </>
                )}
                {manualError && <span style={{ fontSize: 10, color: 'var(--color-accent-red, #f87171)' }}>{manualError}</span>}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <div style={{ fontSize: 11, opacity: 0.7 }}>
                    {pairs.length} pair{pairs.length === 1 ? '' : 's'} found · {failing} below AA
                </div>
                <select className="settings-select" style={{ marginLeft: 'auto', fontSize: 11 }} value={cvd} onChange={(e) => setCvd(e.target.value as CvdType)}>
                    {CVD_OPTIONS.map((o) => (
                        <option key={o.id} value={o.id}>
                            {o.label}
                        </option>
                    ))}
                </select>
            </div>

            {pairs.length === 0 && (
                <div style={{ padding: 24, textAlign: 'center', opacity: 0.5, fontSize: 12 }}>
                    No CSS color pairs found yet — run a scan first.
                </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {pairs.map((p, i) => (
                    <div
                        key={`${p.file}:${p.line}:${i}`}
                        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 6 }}
                    >
                        <CvdSwatch fg={p.fg} bg={p.bg} cvd={cvd} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                                {p.fg} on {p.bg}
                            </div>
                            <div style={{ fontSize: 10, opacity: 0.6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {p.file}:{p.line}
                            </div>
                        </div>
                        <div style={{ fontSize: 12, fontWeight: 600, flexShrink: 0 }}>{p.ratio.toFixed(2)}:1</div>
                        <span
                            className="settings-badge"
                            style={{
                                fontSize: 9,
                                flexShrink: 0,
                                borderColor: p.pass_aa ? 'var(--color-accent-green, #4ade80)' : 'var(--color-accent-red, #f87171)',
                                color: p.pass_aa ? 'var(--color-accent-green, #4ade80)' : 'var(--color-accent-red, #f87171)',
                            }}
                        >
                            AA {p.pass_aa ? 'pass' : 'fail'}
                        </span>
                        <span
                            className="settings-badge"
                            style={{
                                fontSize: 9,
                                flexShrink: 0,
                                borderColor: p.ratio >= p.required_aaa ? 'var(--color-accent-green, #4ade80)' : 'var(--color-text-muted)',
                                color: p.ratio >= p.required_aaa ? 'var(--color-accent-green, #4ade80)' : 'var(--color-text-muted)',
                            }}
                        >
                            AAA {p.ratio >= p.required_aaa ? 'pass' : 'fail'}
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
};

export default ContrastView;
