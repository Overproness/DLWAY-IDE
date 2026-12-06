// Which Python a module detects tools with and runs its scripts with: the open project's (DLWAY: Manage Python, a .venv in the folder, DLWAY_PYTHON), else the
// machine's. AutoML, Pipeline Export and Model Serving show it so a missing package is plainly missing from that one.
import React from 'react';

export const PythonNote: React.FC<{ path: string | null | undefined; style?: React.CSSProperties }> = ({ path, style }) => (
    <span title={path ?? undefined} style={{ fontSize: 10, opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%', ...style }}>
        {path ? `Python: ${path}` : 'Python: not found. Install Python, or choose one in DLWAY: Manage Python.'}
    </span>
);
