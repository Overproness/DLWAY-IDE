import React from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';

const PageEditor: React.FC<{ value: string; onChange: (value: string) => void }> = ({ value, onChange }) => {
    const theme = useStore((s) => s.theme);
    return (
        <MonacoEditor
            height="100%"
            language="markdown"
            theme={theme}
            value={value}
            onChange={(val) => onChange(val ?? '')}
            options={{
                minimap: { enabled: false },
                fontSize: 13,
                wordWrap: 'on',
                padding: { top: 12 },
            }}
        />
    );
};

export default PageEditor;
