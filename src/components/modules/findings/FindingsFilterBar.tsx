import React from 'react';
import type { FindingSeverity, FindingStatus } from '../../../domain/modules/findings';

export interface FindingsFilterState {
    text: string;
    severities: FindingSeverity[];
    statuses: FindingStatus[];
}

const ALL_SEVERITIES: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];
const DEFAULT_STATUSES: FindingStatus[] = ['open', 'acknowledged'];
const ALL_STATUSES: FindingStatus[] = ['open', 'acknowledged', 'fixed', 'false_positive'];

export const DEFAULT_FINDINGS_FILTER: FindingsFilterState = {
    text: '',
    severities: [],
    statuses: DEFAULT_STATUSES,
};

const FindingsFilterBar: React.FC<{
    value: FindingsFilterState;
    onChange: (next: FindingsFilterState) => void;
}> = ({ value, onChange }) => {
    const toggle = <T,>(list: T[], item: T): T[] =>
        list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

    return (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '6px 10px' }}>
            <input
                className="settings-input"
                style={{ flex: 1, minWidth: 160, fontSize: 11 }}
                placeholder="Search findings…"
                value={value.text}
                onChange={(e) => onChange({ ...value, text: e.target.value })}
            />
            <div style={{ display: 'flex', gap: 4 }}>
                {ALL_SEVERITIES.map((s) => (
                    <button
                        key={s}
                        type="button"
                        className="settings-button"
                        style={{
                            fontSize: 10,
                            opacity: value.severities.length === 0 || value.severities.includes(s) ? 1 : 0.4,
                        }}
                        onClick={() => onChange({ ...value, severities: toggle(value.severities, s) })}
                    >
                        {s}
                    </button>
                ))}
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
                {ALL_STATUSES.map((s) => (
                    <button
                        key={s}
                        type="button"
                        className="settings-button"
                        style={{ fontSize: 10, opacity: value.statuses.includes(s) ? 1 : 0.4 }}
                        onClick={() => onChange({ ...value, statuses: toggle(value.statuses, s) })}
                    >
                        {s.replace('_', ' ')}
                    </button>
                ))}
            </div>
        </div>
    );
};

export default FindingsFilterBar;
