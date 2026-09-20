// Prioritized, deduplicated action list — dedupe/ranking already happened
// backend-side (one action per category, fixed priority order); this just
// renders it with a route button per action.

import React from 'react';
import type { PerfAction } from '../../../domain/modules/perfHub';
import { moduleLabel } from '../../../application/modules/perfHub/service';

export interface ActionListProps {
    actions: PerfAction[];
    onOpenModule: (moduleId: string) => void;
}

const ActionList: React.FC<ActionListProps> = ({ actions, onOpenModule }) => {
    if (actions.length === 0) {
        return <div style={{ fontSize: 11, opacity: 0.6 }}>No outstanding actions — nicely optimized.</div>;
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {actions.map((action) => (
                <div key={action.priority} className="settings-card" style={{ padding: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', minWidth: 0 }}>
                        <span style={{ opacity: 0.5, fontSize: 11 }}>{action.priority}.</span>
                        <div>
                            <div style={{ fontSize: 12 }}>{action.title}</div>
                            <div style={{ fontSize: 10, opacity: 0.6 }}>{action.impact}</div>
                        </div>
                    </div>
                    <button type="button" className="settings-button" style={{ flexShrink: 0 }} onClick={() => onOpenModule(action.module)}>
                        → {moduleLabel(action.module)}
                    </button>
                </div>
            ))}
        </div>
    );
};

export default ActionList;
