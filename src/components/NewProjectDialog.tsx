// The "New Project" dialog (docs/native-port/15 item 7): name, place, template, Git, Python.
import React, { useEffect, useState } from 'react';
import { NEW_PROJECT_EVENT, makeProject } from '../application/workspace/newProject';
import { defaultProjectsFolder, pickFolder, type ProjectTemplate } from '../infrastructure/workspace/newProject';

const TEMPLATES: { id: ProjectTemplate; title: string; about: string }[] = [
    { id: 'iris', title: 'Iris classification', about: 'A small table of flowers, a notebook that explores it and trains a model, and a script.' },
    { id: 'digits', title: 'Digits with PyTorch', about: 'Handwritten digits and a small convolutional network that trains on your GPU.' },
    { id: 'python-data-science', title: 'Python data science', about: 'Folders for data, notebooks and code, with the usual libraries listed.' },
    { id: 'empty', title: 'Empty', about: 'A folder with a README and a .gitignore.' },
];

const field: React.CSSProperties = { width: '100%', boxSizing: 'border-box', background: 'var(--vscode-input-background)', color: 'var(--vscode-input-foreground)', border: '1px solid var(--vscode-input-border, var(--vscode-panel-border))', borderRadius: 4, padding: '6px 8px', fontSize: 13 };

const NewProjectDialog: React.FC = () => {
    const [open, setOpen] = useState(false);
    const [name, setName] = useState('my-project');
    const [parent, setParent] = useState('');
    const [template, setTemplate] = useState<ProjectTemplate>('iris');
    const [git, setGit] = useState(true);
    const [python, setPython] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const show = () => {
            setOpen(true);
            setError(null);
            if (!parent) void defaultProjectsFolder().then(setParent).catch(() => {});
        };
        window.addEventListener(NEW_PROJECT_EVENT, show);
        return () => window.removeEventListener(NEW_PROJECT_EVENT, show);
    }, [parent]);

    if (!open) return null;
    const create = async () => {
        setBusy(true);
        setError(null);
        try {
            await makeProject({ parent, name, template, git, python });
            setOpen(false);
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    };
    return (
        <div role="dialog" aria-label="New Project" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }} onMouseDown={(e) => e.target === e.currentTarget && !busy && setOpen(false)}>
            <div style={{ width: 560, maxWidth: '92vw', background: 'var(--vscode-editorWidget-background, var(--vscode-editor-background))', border: '1px solid var(--vscode-panel-border)', borderRadius: 8, padding: 20, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
                <div style={{ fontSize: 16, fontWeight: 600 }}>New Project</div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    Name
                    <input style={field} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    Folder
                    <div style={{ display: 'flex', gap: 6 }}>
                        <input style={field} value={parent} onChange={(e) => setParent(e.target.value)} />
                        <button type="button" className="settings-button" onClick={() => void pickFolder(parent).then((p) => p && setParent(p))}>Browse…</button>
                    </div>
                    <span style={{ fontSize: 11, opacity: 0.6 }}>The project goes in {parent ? `${parent.replace(/[\\/]+$/, '')}/${name}` : '…'}</span>
                </label>
                <div role="radiogroup" aria-label="Template" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    {TEMPLATES.map((t) => (
                        <button key={t.id} type="button" role="radio" aria-checked={template === t.id} onClick={() => setTemplate(t.id)} style={{ textAlign: 'left', background: template === t.id ? 'var(--vscode-list-activeSelectionBackground)' : 'transparent', color: 'inherit', border: `1px solid ${template === t.id ? 'var(--brand-primary, var(--vscode-focusBorder))' : 'var(--vscode-panel-border)'}`, borderRadius: 6, padding: 10, cursor: 'pointer' }}>
                            <div style={{ fontWeight: 600, marginBottom: 4 }}>{t.title}</div>
                            <div style={{ fontSize: 11, opacity: 0.7 }}>{t.about}</div>
                        </button>
                    ))}
                </div>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input type="checkbox" checked={git} onChange={(e) => setGit(e.target.checked)} /> Make it a Git repository
                </label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input type="checkbox" checked={python} onChange={(e) => setPython(e.target.checked)} /> Set up Python for it (a new environment in the project, with numpy, pandas, scikit-learn and matplotlib{template === 'digits' ? ', and PyTorch' : ''})
                </label>
                {error && <div style={{ color: 'var(--vscode-errorForeground)' }}>{error}</div>}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="settings-button" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
                    <button type="button" className="dlway-btn dlway-btn-primary" onClick={() => void create()} disabled={busy || !name.trim() || !parent}>{busy ? 'Creating…' : 'Create'}</button>
                </div>
            </div>
        </div>
    );
};

export default NewProjectDialog;
