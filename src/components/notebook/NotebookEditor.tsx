// A .ipynb in the IDE (docs/native-port/15 item 5): the notebook editor the Web Studio uses too, with the project's
// own Python behind it through DLWAY's kernel (no Jupyter to install).
import React, { useEffect, useMemo, useRef } from 'react';
import NotebookView, { type NotebookHandle } from '../../studio/vendor/lib/notebook/NotebookView';
import { useStore } from '../../store';
import type { EditorTab } from '../../store/types';
import { editorKernel } from '../../application/notebook/editorKernel';
import { existingKernel, kernelFor } from '../../application/notebook/notebookKernels';
import { NOTEBOOK_COMMAND_EVENT, type NotebookCommandDetail } from '../../application/notebook/notebookCommands';
import { saveActiveFile } from '../../application/editor/saveFile';

const NotebookEditor: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const root = useStore((s) => s.activeRoot) || '';
    const theme = useStore((s) => s.theme);
    const handle = useRef<NotebookHandle | null>(null);
    const kernel = useMemo(() => (root ? editorKernel(kernelFor(tab.path, root)) : null), [root, tab.path]);

    // The palette's notebook commands (application/notebook/notebookCommands.ts) for this tab.
    useEffect(() => {
        const onCommand = (event: Event) => {
            const { path, action } = (event as CustomEvent<NotebookCommandDetail>).detail;
            if (path !== tab.path) return;
            if (action === 'runAll') void handle.current?.runAll();
            else if (action === 'clearOutputs') handle.current?.clearOutputs();
            else if (action === 'interrupt') handle.current?.interrupt();
            else if (action === 'restart') void existingKernel(tab.path)?.restart();
        };
        window.addEventListener(NOTEBOOK_COMMAND_EVENT, onCommand);
        return () => window.removeEventListener(NOTEBOOK_COMMAND_EVENT, onCommand);
    }, [tab.path]);

    return (
        <NotebookView
            id={tab.path}
            host="ide"
            value={tab.content}
            theme={theme || 'vs-dark'}
            latest={() => useStore.getState().tabs.find((t) => t.id === tab.id)?.content}
            kernel={kernel}
            noKernelReason="Open the project folder to run cells."
            onChange={(content) => useStore.setState((s) => ({ tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, content, isModified: true } : t)) }))}
            onSave={() => void saveActiveFile()}
            handleRef={handle}
        />
    );
};

export default NotebookEditor;
