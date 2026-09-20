// Inline "track a path" form — appended under the Datasets table.

import React, { useState } from 'react';

export interface TrackDialogProps {
    onTrack: (path: string) => void;
    busy: boolean;
}

const TrackDialog: React.FC<TrackDialogProps> = ({ onTrack, busy }) => {
    const [path, setPath] = useState('');

    return (
        <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
            <input
                className="settings-input"
                style={{ flex: 1, fontSize: 12 }}
                placeholder="path/to/dataset (file or directory, relative to the workspace root)"
                value={path}
                onChange={(e) => setPath(e.target.value)}
            />
            <button
                type="button"
                className="settings-button success"
                disabled={busy || !path.trim()}
                onClick={() => {
                    onTrack(path.trim());
                    setPath('');
                }}
            >
                {busy ? 'Working…' : '+ Track path'}
            </button>
        </div>
    );
};

export default TrackDialog;
