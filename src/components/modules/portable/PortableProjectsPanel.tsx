// Portable Projects: open a project the web Studio exported (or one that arrived through a dlway:// link), see which device a run will use, start it, watch its loss, stop it, resume it,
// and send the result back (the web Studio reads dlway/runs/ when it is next opened). The logic is in `application/modules/portable/service.ts`; the commands are `portable_*` in Rust.
// The Desktop writes only inside the run folders it makes (D-7): never the graph, the model code, the data or the runner.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { portableRepository as repo } from '../../../infrastructure/modules/portable';
import type { PortableDevice, PortableEnv, PortableEvent, PortableProject, PortableRun, RememberedProject } from '../../../domain/modules/portable';
import { deviceLabel, envAdvice, foldEvents, formatDuration, formatMetric, lossCurve, noticesOf, runProgress, runStateLabel } from '../../../application/modules/portable/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner } from '../ModulePanelShell';
import { pyenv, withJob } from '../../../infrastructure/pyenv/api';

const MODULE_ID = 'portable-projects';
const POLL_MS = 1000;

const card: React.CSSProperties = { border: '1px solid var(--color-border, rgba(255,255,255,0.1))', borderRadius: 8, padding: 12, background: 'var(--color-panel, rgba(255,255,255,0.02))' };
const mono: React.CSSProperties = { fontFamily: 'var(--font-mono, monospace)', fontSize: 11 };

const Curve: React.FC<{ points: Array<{ epoch: number; loss: number | null; valLoss: number | null }> }> = ({ points }) => {
    if (points.length < 2) return <div style={{ fontSize: 11, opacity: 0.5 }}>The loss curve appears after the second epoch.</div>;
    const width = 360;
    const height = 90;
    const values = points.flatMap((p) => [p.loss, p.valLoss]).filter((v): v is number => v != null && Number.isFinite(v));
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const span = hi - lo || 1;
    const x = (epoch: number) => ((epoch - points[0].epoch) / (points[points.length - 1].epoch - points[0].epoch || 1)) * (width - 8) + 4;
    const y = (value: number) => height - 6 - ((value - lo) / span) * (height - 12);
    const path = (pick: (p: (typeof points)[number]) => number | null) =>
        points
            .filter((p) => pick(p) != null)
            .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.epoch).toFixed(1)},${y(pick(p) as number).toFixed(1)}`)
            .join(' ');
    return (
        <svg width={width} height={height} role="img" aria-label="Loss by epoch" style={{ display: 'block' }}>
            <path d={path((p) => p.loss)} fill="none" stroke="#4aa3ff" strokeWidth={1.5} />
            <path d={path((p) => p.valLoss)} fill="none" stroke="#f59e0b" strokeWidth={1.5} />
            <text x={4} y={10} fontSize={9} fill="currentColor" opacity={0.6}>{formatMetric(hi, 3)}</text>
            <text x={4} y={height - 1} fontSize={9} fill="currentColor" opacity={0.6}>{formatMetric(lo, 3)}</text>
        </svg>
    );
};

const PortableProjectsPanel: React.FC = () => {
    const open = useStore((s) => s.activeModulePanel) === MODULE_ID;
    const [project, setProject] = useState<PortableProject | null>(null);
    const [remembered, setRemembered] = useState<RememberedProject[]>([]);
    const [runs, setRuns] = useState<PortableRun[]>([]);
    const [env, setEnv] = useState<PortableEnv | null>(null);
    const [device, setDevice] = useState<PortableDevice>('auto');
    const [designId, setDesignId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [events, setEvents] = useState<Record<string, PortableEvent[]>>({});
    const [linkNote, setLinkNote] = useState<string | null>(null);
    const [wanted, setWanted] = useState<{ project: string; run: string | null } | null>(null);
    const [command, setCommand] = useState<string | null>(null);
    const offsets = useRef<Record<string, number>>({});
    const projectPath = project?.root ?? null;

    const refreshRuns = useCallback(async (path: string) => {
        try {
            setRuns(await repo.runs(path));
        } catch (e) {
            setError(String(e));
        }
    }, []);

    const openFolder = useCallback(
        async (path: string) => {
            setError(null);
            try {
                const opened = await repo.open(path);
                setProject(opened);
                setDesignId(opened.designs.find((d) => d.portable)?.id ?? opened.designs[0]?.id ?? null);
                setSelected(null);
                setEvents({});
                offsets.current = {};
                setRemembered(await repo.registryList());
                await refreshRuns(path);
                return opened;
            } catch (e) {
                setProject(null);
                setError(String(e));
                return null;
            }
        },
        [refreshRuns],
    );

    // a dlway:// link: find the project through the registry, or ask for its folder once
    const followLink = useCallback(
        async (url: string) => {
            try {
                const link = await repo.parseLink(url);
                setWanted({ project: link.project, run: link.run });
                const path = await repo.resolve(link.project);
                if (path) {
                    const opened = await openFolder(path);
                    if (opened) {
                        setLinkNote(null);
                        if (link.run) setSelected(link.run);
                    }
                } else {
                    setLinkNote(`The Web Studio asked to open project "${link.project}", and this computer does not know where it is. Choose the folder you exported it to, once; it is remembered.`);
                }
            } catch (e) {
                setError(String(e));
            }
        },
        [openFolder],
    );

    useEffect(() => {
        if (!open) return;
        void repo.registryList().then(setRemembered);
        void repo.takeLink().then((url) => url && followLink(url));
        let off = () => {};
        void repo.onLink(() => {
            void repo.takeLink().then((url) => url && followLink(url));
        }).then((stop) => (off = stop));
        return () => off();
    }, [open, followLink]);

    // the environment is looked at once per project (it starts Python)
    useEffect(() => {
        if (!open || !projectPath) return;
        setEnv(null);
        void repo.envCheck(projectPath).then(setEnv).catch((e) => setError(String(e)));
    }, [open, projectPath]);

    // while a run is live, follow its event log; refresh the table when anything is running
    const live = useMemo(() => runs.filter((r) => r.state === 'running').map((r) => r.id), [runs]);
    useEffect(() => {
        if (!open || !projectPath) return;
        const timer = window.setInterval(async () => {
            const ids = new Set([...live, ...(selected ? [selected] : [])]);
            for (const id of ids) {
                try {
                    const chunk = await repo.events(projectPath, id, offsets.current[id] ?? 0);
                    offsets.current[id] = chunk.offset;
                    if (chunk.events.length) setEvents((all) => ({ ...all, [id]: [...(all[id] ?? []), ...chunk.events] }));
                } catch {
                    /* the run has no log yet */
                }
            }
            if (live.length > 0) await refreshRuns(projectPath);
        }, POLL_MS);
        return () => window.clearInterval(timer);
    }, [open, projectPath, live, selected, refreshRuns]);

    // a process this app started has ended
    useEffect(() => {
        if (!open) return;
        let off = () => {};
        void repo.onRunExit((exit) => {
            if (exit.path === projectPath) {
                void refreshRuns(exit.path);
                void openFolder(exit.path);
            }
        }).then((stop) => (off = stop));
        return () => off();
    }, [open, projectPath, refreshRuns, openFolder]);

    const guard = async (label: string, work: () => Promise<void>) => {
        setBusy(label);
        setError(null);
        try {
            await work();
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(null);
        }
    };

    const chooseFolder = () =>
        guard('Choosing a folder…', async () => {
            const path = await repo.pickFolder();
            if (path) await openFolder(path);
        });

    const chooseZip = () =>
        guard('Choosing a zip…', async () => {
            const zip = await repo.pickZip();
            if (!zip) return;
            const opened = await repo.openZip(zip);
            await openFolder(opened.root);
        });

    const start = (runId?: string, resume = false) =>
        guard(resume ? 'Resuming…' : 'Starting…', async () => {
            if (!projectPath) return;
            const started = await repo.start({ path: projectPath, designId: designId ?? undefined, runId, device, resume });
            setCommand(started.command);
            setSelected(started.run.runId);
            offsets.current[started.run.runId] = 0;
            setEvents((all) => ({ ...all, [started.run.runId]: [] }));
            await refreshRuns(projectPath);
        });

    const advice = envAdvice(env);
    const design = project?.designs.find((d) => d.id === designId) ?? null;
    const selectedRun = runs.find((r) => r.id === selected) ?? null;
    const selectedEvents = selected ? events[selected] ?? [] : [];
    const withLive = (run: PortableRun) => foldEvents(run, run.state === 'running' ? events[run.id] ?? [] : []);
    const canStart = !!project && !!design?.portable && !busy && (env == null || device !== 'cuda' || !!env.torch?.cudaAvailable);

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Portable Projects"
            codicon="rocket"
            status={project ? `${project.name} · revision ${project.revision}` : 'Open a project the web Studio exported'}
            actions={
                <>
                    <button type="button" className="settings-button" onClick={chooseZip} disabled={!!busy} title="A .dlway-project.zip downloaded from the web Studio; it is unpacked next to itself">
                        <i className="codicon codicon-file-zip" /> Open zip…
                    </button>
                    <button type="button" className="settings-button" onClick={chooseFolder} disabled={!!busy}>
                        <i className="codicon codicon-folder-opened" /> Open project folder…
                    </button>
                </>
            }
        >
            <div style={{ position: 'absolute', inset: 0, overflow: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                {error && <PanelErrorBanner message={error} />}
                {linkNote && (
                    <div style={{ ...card, borderColor: '#2563eb' }}>
                        <div style={{ fontSize: 12, marginBottom: 8 }}>{linkNote}</div>
                        <button type="button" className="settings-button success" onClick={chooseFolder} disabled={!!busy}>
                            Choose the folder…
                        </button>
                        {wanted?.run && <span style={{ fontSize: 11, opacity: 0.6, marginLeft: 10 }}>Run: {wanted.run}</span>}
                    </div>
                )}

                {!project && (
                    <>
                        {remembered.length > 0 ? (
                            <div style={card}>
                                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Recent projects</div>
                                {remembered.map((entry) => (
                                    <div key={entry.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0' }}>
                                        <button type="button" className="settings-button" onClick={() => void openFolder(entry.path)}>
                                            {entry.name}
                                        </button>
                                        <span style={{ ...mono, opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.path}</span>
                                        <button type="button" className="settings-button" title="Forget this project" onClick={() => void repo.forget(entry.id).then(() => repo.registryList().then(setRemembered))}>
                                            <i className="codicon codicon-close" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div style={{ position: 'relative', minHeight: 260 }}>
                                <PanelEmptyState
                                    codicon="rocket"
                                    message="Train a web Studio design on this computer's graphics card. In the web Studio, press Scale to GPU, save the project to a folder, then open that folder here."
                                    action={{ label: 'Open project folder…', onClick: () => void chooseFolder() }}
                                />
                            </div>
                        )}
                    </>
                )}

                {project && (
                    <>
                        <div style={card}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                <strong style={{ fontSize: 13 }}>{project.name}</strong>
                                <span style={{ ...mono, opacity: 0.6 }}>{project.id}</span>
                                <span style={{ fontSize: 11, opacity: 0.6 }}>format v{project.formatVersion} · revision {project.revision} · last written by {project.writerApp}</span>
                                <span style={{ flex: 1 }} />
                                <button
                                    type="button"
                                    className="settings-button"
                                    title="Opens the project in the web Studio, which asks for the folder if it does not hold it"
                                    onClick={() => void repo.webUrl(project.id).then((url) => window.open(url, '_blank', 'noopener,noreferrer'))}
                                >
                                    <i className="codicon codicon-link-external" /> Open in Web Studio
                                </button>
                            </div>
                            <div style={{ ...mono, opacity: 0.55, marginTop: 4 }}>{project.root}</div>
                            {project.problems.length > 0 && (
                                <ul style={{ fontSize: 11, color: '#fbbf24', margin: '8px 0 0 16px', padding: 0 }}>
                                    {project.problems.map((problem) => (
                                        <li key={problem}>{problem}</li>
                                    ))}
                                </ul>
                            )}
                        </div>

                        <div style={card}>
                            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                                <label style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 3 }}>
                                    Design
                                    <select className="settings-select" value={designId ?? ''} onChange={(e) => setDesignId(e.target.value)} aria-label="Design">
                                        {project.designs.map((d) => (
                                            <option key={d.id} value={d.id}>
                                                {d.slug}
                                                {d.portable ? '' : ' (browser only)'}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 3 }}>
                                    Device
                                    <select className="settings-select" value={device} onChange={(e) => setDevice(e.target.value as PortableDevice)} aria-label="Device">
                                        <option value="auto">Automatic</option>
                                        <option value="cuda">CUDA (graphics card)</option>
                                        <option value="cpu">CPU</option>
                                        <option value="mps">Apple GPU</option>
                                    </select>
                                </label>
                                <div style={{ fontSize: 12 }} data-testid="portable-device">
                                    <div style={{ fontSize: 11, opacity: 0.6 }}>This run will use</div>
                                    <strong>{device === 'cpu' ? 'CPU' : deviceLabel(env)}</strong>
                                </div>
                                <span style={{ flex: 1 }} />
                                <button type="button" className="settings-button success" disabled={!canStart} onClick={() => void start()} title={design && !design.portable ? 'This design only runs in the browser' : undefined}>
                                    <i className="codicon codicon-play" /> Start a run
                                </button>
                            </div>
                            {design && !design.portable && (
                                <div style={{ fontSize: 11, color: '#fbbf24', marginTop: 8 }}>
                                    This design only runs in the browser: {design.notPortable.join('; ') || 'it uses a layer the portable format cannot carry'}.
                                </div>
                            )}
                            <div style={{ marginTop: 10, fontSize: 12, color: advice.tone === 'ok' ? '#34d399' : advice.tone === 'warn' ? '#fbbf24' : undefined, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }} data-testid="portable-env">
                                <span>{advice.text}</span>
                                {advice.action === 'install-requirements' && (
                                    <button
                                        type="button"
                                        className="settings-button"
                                        disabled={!!busy}
                                        onClick={() => guard('Installing packages…', async () => { await repo.envInstall(project.root, designId ?? undefined); setEnv(await repo.envCheck(project.root)); })}
                                    >
                                        Install the packages
                                    </button>
                                )}
                                {advice.action === 'install-cuda-torch' && (
                                    <button
                                        type="button"
                                        className="settings-button"
                                        disabled={!!busy}
                                        onClick={() => guard('Installing PyTorch with CUDA (about 2.5 GB)…', async () => { await withJob('torch', (jobId) => pyenv.installTorch(jobId, { root: project.root }, 'cuda')); setEnv(await repo.envCheck(project.root)); })}
                                    >
                                        Install PyTorch with CUDA
                                    </button>
                                )}
                            </div>
                            {busy && <div style={{ fontSize: 11, opacity: 0.7, marginTop: 6 }}>{busy}</div>}
                            {command && <div style={{ ...mono, opacity: 0.55, marginTop: 8, wordBreak: 'break-all' }}>{command}</div>}
                        </div>

                        <div style={card}>
                            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
                                <strong style={{ fontSize: 12 }}>Runs</strong>
                                <span style={{ flex: 1 }} />
                                <button type="button" className="settings-button" onClick={() => void refreshRuns(project.root)}>
                                    <i className="codicon codicon-refresh" /> Refresh
                                </button>
                            </div>
                            {runs.length === 0 ? (
                                <div style={{ fontSize: 12, opacity: 0.6 }}>No runs yet. Start one above, or export one from the web Studio.</div>
                            ) : (
                                <table style={{ width: '100%', fontSize: 11, borderCollapse: 'collapse' }}>
                                    <thead>
                                        <tr style={{ textAlign: 'left', opacity: 0.6 }}>
                                            <th>Run</th><th>State</th><th>Device</th><th>Epoch</th><th>Loss</th><th>Val loss</th><th>Accuracy</th><th>Time</th><th />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {runs.map((raw) => {
                                            const run = withLive(raw);
                                            const progress = runProgress(run);
                                            return (
                                                <tr key={run.id} onClick={() => setSelected(run.id)} style={{ cursor: 'pointer', background: selected === run.id ? 'var(--color-active, rgba(255,255,255,0.06))' : undefined }}>
                                                    <td style={mono}>{run.id}</td>
                                                    <td>
                                                        {runStateLabel(run)}
                                                        {progress != null && run.state !== 'finished' && (
                                                            <div style={{ height: 3, background: 'rgba(255,255,255,0.1)', marginTop: 3 }}>
                                                                <div style={{ height: 3, width: `${Math.round(progress * 100)}%`, background: '#4aa3ff' }} />
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td>{run.device ?? '–'}</td>
                                                    <td>{run.epochsDone != null ? `${run.epochsDone}${run.totalEpochs ? ` / ${run.totalEpochs}` : ''}` : '–'}</td>
                                                    <td>{formatMetric(run.loss)}</td>
                                                    <td>{formatMetric(run.valLoss)}</td>
                                                    <td>{formatMetric(run.valAccuracy ?? run.accuracy, 3)}</td>
                                                    <td>{formatDuration(run.durationMs)}</td>
                                                    <td style={{ whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                                                        {run.state === 'not-started' && (
                                                            <button type="button" className="settings-button" disabled={!canStart} onClick={() => void start(run.id)}>Run</button>
                                                        )}
                                                        {run.state === 'running' && (
                                                            <>
                                                                <button type="button" className="settings-button" onClick={() => void repo.stop(project.root, run.id).catch((e) => setError(String(e)))}>Stop</button>{' '}
                                                                <button type="button" className="settings-button" title="End the process now; the run can be resumed from its last checkpoint" onClick={() => void repo.kill(project.root, run.id)}>Force stop</button>
                                                            </>
                                                        )}
                                                        {(run.state === 'incomplete' || (run.state === 'finished' && run.canResume)) && run.canResume && (
                                                            <button type="button" className="settings-button" disabled={!canStart} onClick={() => void start(run.id, true)}>Resume</button>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            )}
                        </div>

                        {selectedRun && (
                            <div style={card}>
                                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{selectedRun.id}</div>
                                {selectedRun.note && <div style={{ fontSize: 11, color: '#fca5a5', marginBottom: 6 }}>{selectedRun.note}</div>}
                                <Curve points={lossCurve(selectedEvents)} />
                                {noticesOf(selectedEvents).map((notice, i) => (
                                    <div key={i} style={{ fontSize: 11, color: '#fbbf24', marginTop: 4 }}>{notice}</div>
                                ))}
                                {selectedRun.state === 'finished' && (
                                    <div style={{ fontSize: 11, opacity: 0.7, marginTop: 8 }}>
                                        The result is in <span style={mono}>dlway/runs/{selectedRun.id}/</span>. Open this project in the web Studio and press <em>Check for new runs</em> to bring it in.
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                )}
            </div>
        </ModulePanelShell>
    );
};

export default PortableProjectsPanel;
