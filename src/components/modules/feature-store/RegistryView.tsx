// Registry browser: feature views (features/ttl/source), entities, feature
// services — read from the native fallback parser (feature_store.yaml +
// tree-sitter python scan), always shown regardless of feast install state.

import React from 'react';
import type { FeastRegistry } from '../../../domain/modules/featureStore';

const SectionHeader: React.FC<{ label: string; count: number }> = ({ label, count }) => (
    <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', margin: '12px 0 6px' }}>
        {label} ({count})
    </div>
);

const RegistryView: React.FC<{ registry: FeastRegistry }> = ({ registry }) => {
    const hasAnything = registry.entities.length > 0 || registry.featureViews.length > 0 || registry.services.length > 0;

    if (!hasAnything) {
        return (
            <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>
                No Feast definitions found. Expected a `feature_store.yaml` with `Entity`/`FeatureView`/`FeatureService` definitions nearby.
            </div>
        );
    }

    return (
        <div style={{ padding: 12, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            {registry.project && <div style={{ opacity: 0.6, marginBottom: 8 }}>project: {registry.project}</div>}

            <SectionHeader label="Feature Views" count={registry.featureViews.length} />
            {registry.featureViews.map((v) => (
                <div key={v.name} style={{ marginBottom: 10, paddingLeft: 8, borderLeft: '2px solid rgba(96,165,250,0.5)' }}>
                    <div style={{ fontWeight: 600 }}>{v.name}</div>
                    <div style={{ opacity: 0.6, fontSize: 11 }}>
                        entities: {v.entities.join(', ') || '—'} {v.ttl && `· ttl ${v.ttl}`} {v.source && `· source: ${v.source}`} · {v.online ? 'online' : 'offline'}
                    </div>
                    {v.features.length > 0 && (
                        <div style={{ fontSize: 11, opacity: 0.8, marginTop: 2 }}>{v.features.map((f) => `${f.name}${f.dtype ? `:${f.dtype}` : ''}`).join(' · ')}</div>
                    )}
                </div>
            ))}
            {registry.featureViews.length === 0 && <div style={{ opacity: 0.5 }}>None found.</div>}

            <SectionHeader label="Entities" count={registry.entities.length} />
            {registry.entities.map((e) => (
                <div key={e.name} style={{ marginBottom: 4 }}>
                    <strong>{e.name}</strong>
                    {e.valueType && <span style={{ opacity: 0.6 }}> ({e.valueType})</span>}
                    {e.joinKey && <span style={{ opacity: 0.6 }}> · join key: {e.joinKey}</span>}
                </div>
            ))}
            {registry.entities.length === 0 && <div style={{ opacity: 0.5 }}>None found.</div>}

            <SectionHeader label="Feature Services" count={registry.services.length} />
            {registry.services.map((s) => (
                <div key={s.name} style={{ marginBottom: 4 }}>
                    <strong>{s.name}</strong> <span style={{ opacity: 0.6 }}>→ [{s.featureViews.join(', ')}]</span>
                </div>
            ))}
            {registry.services.length === 0 && <div style={{ opacity: 0.5 }}>None found.</div>}

            {registry.sources.length > 0 && (
                <>
                    <SectionHeader label="Data Sources" count={registry.sources.length} />
                    {registry.sources.map((s) => (
                        <div key={s.name} style={{ marginBottom: 4 }}>
                            {s.name} <span style={{ opacity: 0.6 }}>({s.kind})</span>
                        </div>
                    ))}
                </>
            )}
        </div>
    );
};

export default RegistryView;
