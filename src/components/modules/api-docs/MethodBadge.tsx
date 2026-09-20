import React from 'react';
import { methodColor } from '../../../application/modules/apiDocs/service';

const MethodBadge: React.FC<{ method: string }> = ({ method }) => (
    <span
        className="settings-badge"
        style={{
            background: 'transparent',
            border: `1px solid ${methodColor(method)}`,
            color: methodColor(method),
            fontSize: 9,
            fontWeight: 700,
            textTransform: 'uppercase',
            minWidth: 40,
            textAlign: 'center',
        }}
    >
        {method}
    </span>
);

export default MethodBadge;
