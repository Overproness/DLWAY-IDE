// One composed-source tile: headline metric + trend sparkline + an
// Open/Install button (install-gated against the module catalog, same
// composition pattern as the Docs Hub).

import React from 'react';
import { Sparkline } from '../charts';

export interface SourceTileProps {
    title: string;
    installed: boolean;
    installing: boolean;
    headline: React.ReactNode;
    trend?: number[];
    onOpen: () => void;
    onInstall: () => void;
}

const SourceTile: React.FC<SourceTileProps> = ({ title, installed, installing, headline, trend, onOpen, onInstall }) => (
    <div className="settings-card" style={{ padding: 10, minWidth: 200, flex: 1 }}>
        <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', opacity: 0.7, marginBottom: 6 }}>{title}</div>
        {installed ? (
            <>
                <div style={{ fontSize: 12, marginBottom: 6 }}>{headline}</div>
                {trend && trend.length > 1 && <Sparkline values={trend} width={140} height={30} />}
                <div style={{ marginTop: 8 }}>
                    <button type="button" className="settings-button" onClick={onOpen}>
                        Open
                    </button>
                </div>
            </>
        ) : (
            <>
                <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 8 }}>Not installed</div>
                <button type="button" className="settings-button success" disabled={installing} onClick={onInstall}>
                    {installing ? 'Installing…' : 'Install'}
                </button>
            </>
        )}
    </div>
);

export default SourceTile;
