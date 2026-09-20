import React, { useState } from 'react';
import type { SchemaNode } from '../../../domain/modules/apiDocs';

const SchemaTree: React.FC<{ node: SchemaNode; name?: string; depth?: number }> = ({ node, name, depth = 0 }) => {
    const [expanded, setExpanded] = useState(depth < 2);
    const indent = depth * 14;

    if (node.kind === 'object') {
        return (
            <div style={{ marginLeft: indent }}>
                {name && (
                    <div style={{ cursor: 'pointer', fontSize: 11 }} onClick={() => setExpanded((v) => !v)}>
                        <span style={{ opacity: 0.5 }}>{expanded ? '▾' : '▸'}</span>{' '}
                        <span style={{ fontFamily: 'var(--font-mono)' }}>{name}</span>{' '}
                        <span style={{ color: 'var(--color-accent-blue)' }}>object</span>
                    </div>
                )}
                {expanded &&
                    node.properties.map(([key, child]) => (
                        <div key={key} style={{ marginLeft: 14 }}>
                            <div style={{ fontSize: 11 }}>
                                <span style={{ fontFamily: 'var(--font-mono)' }}>{key}</span>
                                {node.required.includes(key) && (
                                    <span className="settings-badge" style={{ fontSize: 8, marginLeft: 4, background: 'var(--color-accent-red)' }}>
                                        required
                                    </span>
                                )}
                            </div>
                            <SchemaTree node={child} depth={depth + 1} />
                        </div>
                    ))}
            </div>
        );
    }

    if (node.kind === 'array') {
        return (
            <div style={{ marginLeft: indent, fontSize: 11 }}>
                <span style={{ color: 'var(--color-accent-blue)' }}>array</span> of:
                <SchemaTree node={node.items} depth={depth + 1} />
            </div>
        );
    }

    if (node.kind === 'ref') {
        return (
            <div style={{ marginLeft: indent, fontSize: 11 }}>
                <span style={{ color: 'var(--color-accent-blue)' }}>→ {node.name}</span>
                {node.cyclic && <span style={{ opacity: 0.5 }}> (circular)</span>}
            </div>
        );
    }

    if (node.kind === 'one_of') {
        return (
            <div style={{ marginLeft: indent, fontSize: 11 }}>
                <span style={{ opacity: 0.6 }}>oneOf:</span>
                {node.variants.map((v, i) => (
                    <SchemaTree key={i} node={v} depth={depth + 1} />
                ))}
            </div>
        );
    }

    if (node.kind === 'primitive') {
        return (
            <div style={{ marginLeft: indent, fontSize: 11, color: 'var(--color-accent-blue)' }}>
                {node.type_name}
                {node.format ? ` (${node.format})` : ''}
            </div>
        );
    }

    return <div style={{ marginLeft: indent, fontSize: 11, opacity: 0.5 }}>unknown</div>;
};

export default SchemaTree;
