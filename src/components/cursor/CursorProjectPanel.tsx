import React, { useMemo } from 'react';
import { useStore } from '../../store';

const CursorProjectPanel: React.FC = () => {
    const activeRoot = useStore((state) => state.activeRoot);
    const rules = useStore((state) => state.globalSteeringRule);

    const rootLabel = useMemo(() => {
        if (!activeRoot) return 'No workspace selected';
        return activeRoot.replace(/^.*[\\/]/, '') || activeRoot;
    }, [activeRoot]);

    return (
        <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Cursor Project Rules</div>
            <div style={{ fontSize: 11, opacity: 0.72, lineHeight: 1.5 }}>
                Workspace: <span style={{ color: 'var(--vscode-foreground)' }}>{rootLabel}</span>
            </div>
            <div style={{ fontSize: 11, opacity: 0.72, lineHeight: 1.5 }}>
                Active steering: {rules?.trim() ? 'global instructions configured' : 'none configured'}
            </div>
        </div>
    );
};

export default CursorProjectPanel;
