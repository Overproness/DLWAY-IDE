import React from 'react';
import type { OpenApiModel } from '../../../domain/modules/apiDocs';
import { groupOperationsByTag } from '../../../application/modules/apiDocs/service';
import MethodBadge from './MethodBadge';
import SchemaTree from './SchemaTree';

const ReferenceView: React.FC<{ model: OpenApiModel }> = ({ model }) => {
    const groups = groupOperationsByTag(model);
    return (
        <div style={{ padding: '12px 20px', overflowY: 'auto', height: '100%' }}>
            <h2 style={{ fontSize: 16, marginBottom: 4 }}>{model.info.title}</h2>
            <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 16 }}>
                v{model.info.version} · OpenAPI {model.version}
                {model.servers.length > 0 && ` · ${model.servers[0]}`}
            </div>
            {model.info.description && <p style={{ fontSize: 12, opacity: 0.8 }}>{model.info.description}</p>}

            {groups.map((group) => (
                <div key={group.tag} style={{ marginBottom: 20 }}>
                    <h3 style={{ fontSize: 13, fontWeight: 600, borderBottom: '1px solid var(--color-border)', paddingBottom: 4 }}>
                        {group.tag}
                    </h3>
                    {group.operations.map((op) => (
                        <div key={op.id} id={`op-${op.id}`} className="settings-card" style={{ margin: '8px 0' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <MethodBadge method={op.method} />
                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{op.path}</span>
                                {op.deprecated && (
                                    <span className="settings-badge" style={{ background: 'var(--color-accent-yellow)', fontSize: 8 }}>
                                        deprecated
                                    </span>
                                )}
                            </div>
                            {op.summary && <div style={{ fontSize: 12, marginTop: 4 }}>{op.summary}</div>}
                            {op.parameters.length > 0 && (
                                <table style={{ width: '100%', marginTop: 8, fontSize: 11, borderCollapse: 'collapse' }}>
                                    <thead>
                                        <tr style={{ opacity: 0.6, textAlign: 'left' }}>
                                            <th>Name</th>
                                            <th>In</th>
                                            <th>Type</th>
                                            <th>Required</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {op.parameters.map((p) => (
                                            <tr key={p.name}>
                                                <td style={{ fontFamily: 'var(--font-mono)' }}>{p.name}</td>
                                                <td>{p.location}</td>
                                                <td>{p.schema_type ?? '—'}</td>
                                                <td>{p.required ? 'yes' : 'no'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                            <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                {op.responses.map((r) => (
                                    <span
                                        key={r.status}
                                        className="settings-badge"
                                        style={{
                                            background: 'transparent',
                                            border: `1px solid ${r.status.startsWith('2') ? 'var(--color-accent-green)' : r.status.startsWith('4') ? 'var(--color-accent-yellow)' : 'var(--color-accent-red)'}`,
                                            fontSize: 9,
                                        }}
                                        title={r.description}
                                    >
                                        {r.status}
                                    </span>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
            ))}

            {Object.keys(model.schemas).length > 0 && (
                <div>
                    <h3 style={{ fontSize: 13, fontWeight: 600, borderBottom: '1px solid var(--color-border)', paddingBottom: 4 }}>Schemas</h3>
                    {Object.entries(model.schemas).map(([name, node]) => (
                        <div key={name} className="settings-card" style={{ margin: '8px 0', padding: 8 }}>
                            <SchemaTree node={node} name={name} />
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default ReferenceView;
