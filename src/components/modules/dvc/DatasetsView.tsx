// Tracked-data table (from `.dvc` pointer files — the native fallback
// parser, so this renders whether or not `dvc` itself is installed).

import React from 'react';
import type { DvcTracked } from '../../../domain/modules/dvc';
import { formatBytes } from '../../../application/modules/dvc/service';
import TrackDialog from './TrackDialog';

export interface DatasetsViewProps {
    tracked: DvcTracked[];
    onTrack: (path: string) => void;
    onPush: (path: string) => void;
    busy: boolean;
}

const STATE_COLOR: Record<string, string> = { clean: '#4ade80', modified: '#fbbf24', 'not-in-cache': '#f87171' };

const DatasetsView: React.FC<DatasetsViewProps> = ({ tracked, onTrack, onPush, busy }) => (
    <div style={{ padding: 12, overflowY: 'auto', height: '100%' }}>
        <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
            <thead>
                <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 10, textTransform: 'uppercase' }}>
                    <th style={{ paddingBottom: 4 }}>Path</th>
                    <th>Size</th>
                    <th>Hash</th>
                    <th>Cached</th>
                    <th>State</th>
                    <th />
                </tr>
            </thead>
            <tbody>
                {tracked.map((t) => (
                    <tr key={t.path} style={{ borderTop: '1px solid var(--color-border)' }}>
                        <td style={{ padding: '4px 0', fontFamily: 'var(--font-mono)' }}>{t.path}</td>
                        <td>{formatBytes(t.size)}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', opacity: 0.7 }}>{t.hash ? `${t.hash.slice(0, 10)}…` : '—'}</td>
                        <td>{t.cached ? '✓' : t.remoteCached ? 'remote' : '—'}</td>
                        <td style={{ color: STATE_COLOR[t.state] ?? undefined }}>
                            {t.state}
                            {t.state === 'modified' ? ' ⚠' : ''}
                        </td>
                        <td>
                            <button type="button" className="settings-button" disabled={busy} onClick={() => onPush(t.path)}>
                                push
                            </button>
                        </td>
                    </tr>
                ))}
                {tracked.length === 0 && (
                    <tr>
                        <td colSpan={6} style={{ opacity: 0.5, padding: '12px 0' }}>
                            No tracked data yet — track a path below.
                        </td>
                    </tr>
                )}
            </tbody>
        </table>
        <TrackDialog onTrack={onTrack} busy={busy} />
    </div>
);

export default DatasetsView;
