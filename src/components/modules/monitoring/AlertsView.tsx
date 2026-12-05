// All alerts across scored batches (most recent first) + a "retrain in the
// Model Builder" hand-off. Per-alert acknowledgement isn't implemented in this
// version — alerts are recomputed fresh from each scored batch rather than
// stored as individually-mutable records, so there's no ack state to
// persist against; this view is informational history, not a queue.

import React from 'react';
import type { DriftReport } from '../../../domain/modules/monitoring';
import { alertSeverityColor, formatAlert } from '../../../application/modules/monitoring/service';

export interface AlertsViewProps {
    batches: DriftReport[];
    onRetrain: () => void;
}

const AlertsView: React.FC<AlertsViewProps> = ({ batches, onRetrain }) => {
    const sorted = [...batches].sort((a, b) => b.at.localeCompare(a.at));
    const withAlerts = sorted.filter((b) => b.alerts.length > 0);

    return (
        <div style={{ padding: 12, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            <div style={{ marginBottom: 12 }}>
                <button type="button" className="settings-button" onClick={onRetrain}>
                    → Retrain in the Model Builder
                </button>
            </div>
            {withAlerts.length === 0 && <div style={{ opacity: 0.5 }}>No alerts yet.</div>}
            {withAlerts.map((batch) => (
                <div key={batch.batchId} style={{ marginBottom: 12 }}>
                    <div style={{ opacity: 0.6, marginBottom: 4 }}>
                        batch {batch.batchId.slice(0, 8)} · {new Date(batch.at).toLocaleString()}
                    </div>
                    {batch.alerts.map((a, i) => (
                        <div key={i} style={{ color: alertSeverityColor(a.severity), marginBottom: 2 }}>
                            {formatAlert(a)}
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
};

export default AlertsView;
