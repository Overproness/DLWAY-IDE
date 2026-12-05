// DLWAY: Manage Python. The project's environment, the packages in it, the GPU, and what is running.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { usePythonStore } from '../../../application/python/pythonStore';
import { pickPythonInterpreter, pickRequirementsFile } from '../../../application/python/pickers';
import { pyenv, type PyEnvironment } from '../../../infrastructure/pyenv/api';
import { NewEnvironmentForm, buttonStyle } from './NewEnvironmentForm';
import { confirmed } from '../../../infrastructure/tauri/confirm';
import { exportRequirements, lookUpPackage, lookupName } from '../../../application/python/packages';
import type { PackageInfo } from '../../../infrastructure/pyenv/api';

const Section: React.FC<{ title: string; actions?: React.ReactNode; children: React.ReactNode }> = ({ title, actions, children }) => (
    <section style={{ marginBottom: 22 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--vscode-panel-border)', paddingBottom: 4, marginBottom: 8 }}>
            <h3 style={{ margin: 0, fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.06em', opacity: 0.85 }}>{title}</h3>
            <div style={{ display: 'flex', gap: 6 }}>{actions}</div>
        </div>
        {children}
    </section>
);

const kindLabel = (env: PyEnvironment) => (env.kind === 'venv' ? 'venv' : env.kind === 'conda' ? 'conda' : 'installed Python');

const Environments: React.FC<{ onNew: () => void }> = ({ onNew }) => {
    const { current, environments, select, remove } = usePythonStore();
    const [message, setMessage] = useState<string | null>(null);

    const browse = async () => {
        const python = await pickPythonInterpreter();
        if (python) await select(python);
    };

    return (
        <Section
            title="Environments"
            actions={
                <>
                    <button type="button" onClick={onNew} style={buttonStyle(true)}>
                        + New environment
                    </button>
                    <button type="button" onClick={() => void browse()} style={buttonStyle(false)}>
                        Use an existing Python…
                    </button>
                </>
            }
        >
            {environments.length === 0 ? (
                <p style={{ fontSize: 12, opacity: 0.7 }}>No Python found on this computer yet. Create an environment and DLWAY downloads Python for you.</p>
            ) : (
                <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                    <tbody>
                        {environments.map((env) => {
                            const active = current?.python === env.python;
                            return (
                                <tr key={env.id} style={{ background: active ? 'var(--vscode-list-activeSelectionBackground)' : undefined }}>
                                    <td style={{ padding: '4px 8px', width: 18 }}>{active ? '●' : ''}</td>
                                    <td style={{ padding: '4px 8px' }}>
                                        <div style={{ fontWeight: 500 }}>{env.name}</div>
                                        <div style={{ opacity: 0.6, fontSize: 11, wordBreak: 'break-all' }}>{env.python}</div>
                                    </td>
                                    <td style={{ padding: '4px 8px', whiteSpace: 'nowrap' }}>Python {env.version}</td>
                                    <td style={{ padding: '4px 8px', whiteSpace: 'nowrap', opacity: 0.8 }}>{kindLabel(env)}</td>
                                    <td style={{ padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                        {!active && (
                                            <button type="button" onClick={() => void select(env.python)} style={buttonStyle(false)} aria-label={`Use ${env.name}`}>
                                                Use
                                            </button>
                                        )}{' '}
                                        {env.managed && (
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    if (await confirmed(`Delete ${env.name}? Its packages are removed. Your code is not touched.`)) void remove(env);
                                                }}
                                                style={buttonStyle(false)}
                                                aria-label={`Delete ${env.name}`}
                                            >
                                                Delete
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            )}
            {message && <p style={{ fontSize: 12 }}>{message}</p>}
            <p style={{ fontSize: 11, opacity: 0.65, marginTop: 8 }}>
                The one marked ● is used by terminals, the Studio's code runner and Train on GPU for this project.
            </p>
        </Section>
    );
};

const Packages: React.FC = () => {
    const { root, current, packages, outdated, install, uninstall, installRequirements, checkUpdates, job } = usePythonStore();
    const [filter, setFilter] = useState('');
    const [spec, setSpec] = useState('');
    const busy = job.running;
    // A single name typed into the install box is looked up on PyPI (latest version and what it is).
    const [found, setFound] = useState<{ name: string; info?: PackageInfo; error?: string } | null>(null);
    useEffect(() => {
        const name = lookupName(spec);
        if (!name) return setFound(null);
        let stale = false;
        const timer = window.setTimeout(() => {
            lookUpPackage(name).then(
                (info) => !stale && setFound({ name, info }),
                (error) => !stale && setFound({ name, error: error instanceof Error ? error.message : String(error) }),
            );
        }, 500);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [spec]);

    const shown = useMemo(() => (packages ?? []).filter((p) => p.name.toLowerCase().includes(filter.toLowerCase())), [packages, filter]);
    if (!current) return null;

    return (
        <Section
            title={`Packages${packages ? ` (${packages.length})` : ''}`}
            actions={
                <>
                    <button type="button" disabled={busy} onClick={() => void checkUpdates()} style={buttonStyle(false)}>
                        Check for updates
                    </button>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                            const file = await pickRequirementsFile();
                            if (file) await installRequirements(file);
                        }}
                        style={buttonStyle(false)}
                    >
                        Install from requirements.txt…
                    </button>
                    <button
                        type="button"
                        disabled={busy || !root || !packages?.length}
                        onClick={() => root && packages && void exportRequirements(root, packages)}
                        style={buttonStyle(false)}
                        title="Writes the installed packages, with their versions, to requirements.txt in the project"
                    >
                        Export requirements.txt
                    </button>
                </>
            }
        >
            <form
                onSubmit={async (event) => {
                    event.preventDefault();
                    const specs = spec.split(/[\s,]+/).filter(Boolean);
                    if (specs.length && (await install(specs))) setSpec('');
                }}
                style={{ display: 'flex', gap: 6, marginBottom: 8 }}
            >
                <input
                    aria-label="Packages to install"
                    value={spec}
                    onChange={(e) => setSpec(e.target.value)}
                    placeholder="Install a package, for example pandas or numpy>=1.26"
                    style={{ flex: 1, background: 'var(--vscode-input-background)', color: 'var(--vscode-input-foreground)', border: '1px solid var(--vscode-panel-border)', padding: '4px 6px', fontSize: 12 }}
                />
                <button type="submit" disabled={busy || !spec.trim()} style={buttonStyle(true)}>
                    Install
                </button>
            </form>
            {found && found.name === lookupName(spec) && (
                <p style={{ fontSize: 12, margin: '-2px 0 8px', opacity: 0.85 }} aria-live="polite">
                    {found.info ? (
                        <>
                            <strong>{found.info.name}</strong> {found.info.version}
                            {found.info.summary && ` — ${found.info.summary}`}
                            {found.info.requiresPython && <span style={{ opacity: 0.7 }}> (Python {found.info.requiresPython})</span>}
                            {packages?.some((p) => p.name.toLowerCase() === found.info!.name.toLowerCase()) && <span style={{ opacity: 0.7 }}> · installed</span>}
                        </>
                    ) : (
                        <span style={{ opacity: 0.75 }}>{found.error}</span>
                    )}
                </p>
            )}
            <input
                aria-label="Filter installed packages"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter installed packages"
                style={{ width: '100%', boxSizing: 'border-box', marginBottom: 6, background: 'transparent', color: 'inherit', border: '1px solid var(--vscode-panel-border)', padding: '3px 6px', fontSize: 12 }}
            />
            {packages === null ? (
                <p style={{ fontSize: 12, opacity: 0.7 }}>Reading the installed packages…</p>
            ) : (
                <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid var(--vscode-panel-border)' }}>
                    <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                        <tbody>
                            {shown.map((p) => {
                                const latest = outdated?.[p.name.toLowerCase()];
                                return (
                                    <tr key={p.name}>
                                        <td style={{ padding: '2px 8px' }}>{p.name}</td>
                                        <td style={{ padding: '2px 8px', opacity: 0.8 }}>{p.version}</td>
                                        <td style={{ padding: '2px 8px' }}>
                                            {latest && (
                                                <button type="button" disabled={busy} onClick={() => void install([`${p.name}==${latest}`])} style={buttonStyle(false)} title={`Update to ${latest}`}>
                                                    Update to {latest}
                                                </button>
                                            )}
                                        </td>
                                        <td style={{ padding: '2px 8px', textAlign: 'right' }}>
                                            <button type="button" disabled={busy} onClick={() => void uninstall([p.name])} style={buttonStyle(false)} aria-label={`Uninstall ${p.name}`}>
                                                Uninstall
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                            {shown.length === 0 && (
                                <tr>
                                    <td style={{ padding: 8, opacity: 0.7 }}>{filter ? 'No installed package matches.' : 'Nothing is installed in this environment.'}</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </Section>
    );
};

const ROCM_GUIDE = navigator.userAgent.includes('Windows')
    ? 'https://rocm.docs.amd.com/projects/radeon-ryzen/en/latest/docs/install/installrad/windows/install-pytorch.html'
    : 'https://pytorch.org/get-started/locally/';

const GpuCard: React.FC = () => {
    const { gpu, current, refreshGpu, installTorch, packages, job } = usePythonStore();
    useEffect(() => {
        void refreshGpu();
        const timer = window.setInterval(() => void refreshGpu(), 3000);
        return () => window.clearInterval(timer);
    }, [refreshGpu]);
    const hasTorch = packages?.some((p) => p.name.toLowerCase() === 'torch');
    // Without an NVIDIA GPU, an AMD one can run PyTorch's ROCm build (asked once; the adapters do not change).
    const [amd, setAmd] = useState<string | null>(null);
    useEffect(() => {
        if (gpu) return;
        let live = true;
        void pyenv.amdGpu().then((name) => live && setAmd(name), () => undefined);
        return () => {
            live = false;
        };
    }, [gpu]);
    return (
        <Section title="GPU">
            {gpu ? (
                <div style={{ fontSize: 12, lineHeight: 1.7 }}>
                    <div style={{ fontWeight: 500 }}>{gpu.name}</div>
                    <div style={{ opacity: 0.8 }}>
                        Driver {gpu.driver}
                        {gpu.cuda ? ` · supports CUDA ${gpu.cuda}` : ''}
                        {gpu.utilization !== null ? ` · ${Math.round(gpu.utilization)}% busy` : ''}
                        {gpu.memoryUsedMb !== null && gpu.memoryTotalMb !== null ? ` · ${(gpu.memoryUsedMb / 1024).toFixed(1)} of ${(gpu.memoryTotalMb / 1024).toFixed(1)} GB used` : ''}
                    </div>
                    {current && (
                        <div style={{ marginTop: 6 }}>
                            {hasTorch ? 'PyTorch is installed in this environment.' : 'PyTorch is not installed in this environment.'}{' '}
                            <button type="button" disabled={job.running} onClick={() => void installTorch('auto')} style={buttonStyle(false)}>
                                {hasTorch ? 'Reinstall PyTorch for this GPU' : 'Install PyTorch with GPU support'}
                            </button>
                        </div>
                    )}
                </div>
            ) : amd ? (
                <div style={{ fontSize: 12, lineHeight: 1.7 }}>
                    <div style={{ fontWeight: 500 }}>{amd}</div>
                    <div style={{ opacity: 0.8 }}>
                        PyTorch uses an AMD GPU through its ROCm build.{' '}
                        {navigator.userAgent.includes('Windows')
                            ? "On Windows that is AMD's build (Radeon RX 7000 and 9000, Ryzen AI; current AMD driver), which needs Python 3.12."
                            : 'On Linux it needs ROCm installed with the driver.'}{' '}
                        <a href={ROCM_GUIDE} target="_blank" rel="noreferrer">
                            How to set it up
                        </a>
                    </div>
                    {current && (
                        <div style={{ marginTop: 6 }}>
                            {hasTorch ? 'PyTorch is installed in this environment.' : 'PyTorch is not installed in this environment.'}{' '}
                            <button type="button" disabled={job.running} onClick={() => void installTorch('rocm')} style={buttonStyle(false)}>
                                {hasTorch ? 'Reinstall PyTorch for this AMD GPU' : 'Install PyTorch for this AMD GPU (ROCm)'}
                            </button>
                        </div>
                    )}
                </div>
            ) : (
                <p style={{ fontSize: 12, opacity: 0.75, margin: 0 }}>No NVIDIA or AMD GPU was found. Training runs on the CPU, or in the browser with WebGPU.</p>
            )}
        </Section>
    );
};

const JobLog: React.FC = () => {
    const { job, cancel, clearJob } = usePythonStore();
    const end = useRef<HTMLDivElement>(null);
    // Not `useEffect(() => el.scrollIntoView())`: newer Chromium returns a Promise from scrollIntoView, and React refuses an effect that returns one.
    useEffect(() => {
        end.current?.scrollIntoView?.({ block: 'end' });
    }, [job.lines.length]);
    if (!job.running && !job.lines.length && !job.error) return null;
    return (
        <div style={{ position: 'sticky', bottom: 0, background: 'var(--vscode-editor-background)', borderTop: '1px solid var(--vscode-panel-border)', padding: '8px 0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 4 }}>
                <strong>{job.label || 'Python'}</strong>
                <span style={{ opacity: 0.7 }}>{job.running ? 'running…' : job.error ? 'stopped' : 'done'}</span>
                <span style={{ flex: 1 }} />
                {job.running ? (
                    <button type="button" onClick={cancel} style={buttonStyle(false)}>
                        Cancel
                    </button>
                ) : (
                    <button type="button" onClick={clearJob} style={buttonStyle(false)}>
                        Close
                    </button>
                )}
            </div>
            {job.error && (
                <div role="alert" style={{ color: 'var(--vscode-errorForeground, #f48771)', fontSize: 12, marginBottom: 4 }}>
                    {job.error}
                </div>
            )}
            <div aria-label="Task output" style={{ maxHeight: 160, overflow: 'auto', fontFamily: 'var(--vscode-editor-font-family, monospace)', fontSize: 11, whiteSpace: 'pre-wrap' }}>
                {job.lines.map((line, i) => (
                    <div key={i} style={{ opacity: line.stream === 'stderr' ? 0.75 : 1, fontWeight: line.stream === 'status' ? 600 : 400 }}>
                        {line.text}
                    </div>
                ))}
                <div ref={end} />
            </div>
        </div>
    );
};

const PythonView: React.FC = () => {
    const activeRoot = useStore((s) => s.activeRoot);
    const { bind, current, needed, status, refreshPackages } = usePythonStore();
    const [creating, setCreating] = useState(false);

    useEffect(() => {
        void bind(activeRoot || null);
    }, [activeRoot, bind]);
    useEffect(() => {
        if (current) void refreshPackages();
    }, [current?.python, refreshPackages]);
    useEffect(() => {
        if (needed) setCreating(true);
    }, [needed]);

    return (
        <div style={{ height: '100%', overflow: 'auto', padding: '16px 24px', boxSizing: 'border-box', color: 'var(--vscode-foreground)', background: 'var(--vscode-editor-background)' }}>
            <h2 style={{ margin: '0 0 4px', fontSize: 18, fontWeight: 600 }}>Python</h2>
            <p style={{ margin: '0 0 16px', fontSize: 12, opacity: 0.75 }}>
                DLWAY downloads and manages Python for you. Nothing is installed system-wide and your PATH is not changed.
                {status?.uv ? '' : ' The Python manager (uv) is downloaded the first time you create an environment.'}
            </p>

            {!activeRoot ? (
                <p style={{ fontSize: 13 }}>Open a folder first: a Python environment belongs to a project.</p>
            ) : (
                <>
                    <Section title="This project uses">
                        {current ? (
                            <div style={{ fontSize: 13 }}>
                                <strong>
                                    Python {current.version}
                                </strong>{' '}
                                in {current.name} <span style={{ opacity: 0.7 }}>({kindLabel(current)})</span>
                                <div style={{ fontSize: 11, opacity: 0.65, wordBreak: 'break-all' }}>{current.python}</div>
                            </div>
                        ) : (
                            <div style={{ fontSize: 13 }}>
                                No Python is set up for this project yet.{' '}
                                {!creating && (
                                    <button type="button" onClick={() => setCreating(true)} style={buttonStyle(true)}>
                                        Set up Python
                                    </button>
                                )}
                            </div>
                        )}
                    </Section>
                    {creating && (
                        <div style={{ marginBottom: 22 }}>
                            <NewEnvironmentForm onDone={() => setCreating(false)} />
                        </div>
                    )}
                    <Environments onNew={() => setCreating(true)} />
                    <Packages />
                    <GpuCard />
                </>
            )}
            <JobLog />
        </div>
    );
};

export default PythonView;
