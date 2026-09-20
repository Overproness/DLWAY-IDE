// Policy tab: editable cache rules table + one-click presets.

import React from 'react';
import type { CacheRule, CachePolicy } from '../../../domain/modules/cdnConfigurator';
import { CDN_PRESETS, buildCacheControl } from '../../../application/modules/cdnConfigurator/service';

export interface PolicyTableProps {
    policy: CachePolicy;
    onChange: (policy: CachePolicy) => void;
}

function emptyRule(): CacheRule {
    return { pattern: '/*', visibility: 'public', no_store: false, no_cache: false, immutable: false };
}

const PolicyTable: React.FC<PolicyTableProps> = ({ policy, onChange }) => {
    const updateRule = (i: number, patch: Partial<CacheRule>) => {
        const rules = policy.rules.map((r, idx) => (idx === i ? { ...r, ...patch } : r));
        onChange({ rules });
    };

    const addRule = () => onChange({ rules: [...policy.rules, emptyRule()] });
    const removeRule = (i: number) => onChange({ rules: policy.rules.filter((_, idx) => idx !== i) });
    const applyPreset = (key: keyof typeof CDN_PRESETS) => onChange(CDN_PRESETS[key]);

    return (
        <div style={{ padding: 16, height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11 }}>
                <span style={{ opacity: 0.7 }}>Presets:</span>
                <button type="button" className="settings-button" onClick={() => applyPreset('spa')}>
                    SPA
                </button>
                <button type="button" className="settings-button" onClick={() => applyPreset('staticSite')}>
                    Static site
                </button>
                <button type="button" className="settings-button" onClick={() => applyPreset('api')}>
                    API
                </button>
                <button type="button" className="settings-button" onClick={() => applyPreset('nextjs')}>
                    Next.js
                </button>
                <button type="button" className="settings-button success" onClick={addRule} style={{ marginLeft: 'auto' }}>
                    + rule
                </button>
            </div>

            <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                    <thead style={{ background: 'var(--color-surface-raised)' }}>
                        <tr>
                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>pattern</th>
                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>visibility</th>
                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>max-age</th>
                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>immutable</th>
                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>no-store</th>
                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>no-cache</th>
                            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Cache-Control</th>
                            <th style={{ padding: '4px 8px' }} />
                        </tr>
                    </thead>
                    <tbody>
                        {policy.rules.map((rule, i) => (
                            <tr key={i} style={{ borderTop: '1px solid var(--color-border)' }}>
                                <td style={{ padding: '4px 8px' }}>
                                    <input className="settings-input" style={{ width: 160 }} value={rule.pattern} onChange={(e) => updateRule(i, { pattern: e.target.value })} />
                                </td>
                                <td style={{ padding: '4px 8px' }}>
                                    <select className="settings-select" value={rule.visibility} onChange={(e) => updateRule(i, { visibility: e.target.value as CacheRule['visibility'] })}>
                                        <option value="public">public</option>
                                        <option value="private">private</option>
                                    </select>
                                </td>
                                <td style={{ padding: '4px 8px' }}>
                                    <input
                                        className="settings-input"
                                        style={{ width: 90 }}
                                        type="number"
                                        value={rule.max_age ?? ''}
                                        onChange={(e) => updateRule(i, { max_age: e.target.value === '' ? null : Number(e.target.value) })}
                                    />
                                </td>
                                <td style={{ padding: '4px 8px', textAlign: 'center' }}>
                                    <input type="checkbox" checked={rule.immutable} onChange={(e) => updateRule(i, { immutable: e.target.checked })} />
                                </td>
                                <td style={{ padding: '4px 8px', textAlign: 'center' }}>
                                    <input type="checkbox" checked={rule.no_store} onChange={(e) => updateRule(i, { no_store: e.target.checked })} />
                                </td>
                                <td style={{ padding: '4px 8px', textAlign: 'center' }}>
                                    <input type="checkbox" checked={rule.no_cache} onChange={(e) => updateRule(i, { no_cache: e.target.checked })} />
                                </td>
                                <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)', opacity: 0.7 }}>{buildCacheControl(rule)}</td>
                                <td style={{ padding: '4px 8px' }}>
                                    <button type="button" className="settings-button danger" onClick={() => removeRule(i)}>
                                        remove
                                    </button>
                                </td>
                            </tr>
                        ))}
                        {policy.rules.length === 0 && (
                            <tr>
                                <td colSpan={8} style={{ padding: 16, textAlign: 'center', opacity: 0.6 }}>
                                    No rules yet — add one or apply a preset.
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

export default PolicyTable;
