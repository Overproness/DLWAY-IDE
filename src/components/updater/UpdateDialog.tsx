// The update window: what is new, the download's progress, and the restart. Also the notice the automatic check
// shows. What happens behind it is application/updater/checkForUpdates.ts.
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { version as APP_VERSION } from '../../../package.json';
import {
    AUTO_CHECK_KEY,
    checkForUpdates,
    checkOnStart,
    closeUpdate,
    downloadUpdate,
    installUpdate,
    showFoundUpdate,
    subscribeUpdate,
    updateState,
} from '../../application/updater/checkForUpdates';
import { sendInstallPing, setSharingInstallCount, sharingInstallCount } from '../../application/telemetry/installPing';
import { renderMarkdown } from '../../studio/vendor/lib/notebook/markdown';
import './updater.css';

const DOWNLOAD_PAGE = 'https://dlway.org/download';
const mb = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

const UpdateDialog: React.FC = () => {
    const state = useSyncExternalStore(subscribeUpdate, updateState);
    const [auto, setAuto] = useState(() => localStorage.getItem(AUTO_CHECK_KEY) === '1');
    const [share, setShare] = useState(() => sharingInstallCount());

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void checkOnStart();
            void sendInstallPing();
        }, 6000);
        return () => window.clearTimeout(timer);
    }, []);

    useEffect(() => {
        if (state.phase === 'closed') return;
        setShare(sharingInstallCount());
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            closeUpdate();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [state.phase]);

    if (state.phase === 'closed') {
        if (!state.announce) return null;
        return (
            <div className="upd-toast" role="status">
                <span>
                    <strong>DLWAY {state.version}</strong> is available.
                </span>
                <button type="button" className="upd-button upd-primary" onClick={showFoundUpdate}>
                    See what's new
                </button>
                <button type="button" className="upd-x" aria-label="Dismiss" onClick={closeUpdate}>
                    ×
                </button>
            </div>
        );
    }

    const percent = state.total ? Math.min(100, Math.round((state.received / state.total) * 100)) : 0;
    const heading = {
        checking: 'Checking for updates…',
        latest: 'You’re up to date',
        available: 'A new version of DLWAY',
        downloading: 'Downloading the update',
        ready: 'Ready to install',
        installing: 'Installing…',
        error: 'The update did not work',
    }[state.phase];
    const hasNotes = !!state.notes.trim() && ['available', 'downloading', 'ready'].includes(state.phase);

    return (
        <div className="upd-back" onMouseDown={(e) => e.target === e.currentTarget && closeUpdate()}>
            <div className="upd" role="dialog" aria-modal="true" aria-label={heading}>
                <header>
                    <div className="upd-mark" data-phase={state.phase} aria-hidden="true">
                        {state.phase === 'latest' ? '✓' : state.phase === 'error' ? '!' : '↑'}
                    </div>
                    <div>
                        <h2>{heading}</h2>
                        <p>
                            {state.phase === 'latest' && `DLWAY ${APP_VERSION} is the newest version.`}
                            {state.phase === 'checking' && `You have DLWAY ${APP_VERSION}.`}
                            {['available', 'downloading', 'ready', 'installing'].includes(state.phase) && (
                                <>
                                    <span className="upd-chip">{state.currentVersion}</span> → <span className="upd-chip upd-new">{state.version}</span>
                                    {state.date && <span className="upd-date"> · {state.date.slice(0, 10)}</span>}
                                </>
                            )}
                        </p>
                    </div>
                    {state.phase !== 'installing' && (
                        <button type="button" className="upd-x" aria-label="Close" onClick={closeUpdate}>
                            ×
                        </button>
                    )}
                </header>

                {hasNotes && (
                    <div
                        className="upd-notes"
                        dangerouslySetInnerHTML={{ __html: renderMarkdown(state.notes) }}
                        onClick={(e) => {
                            const link = (e.target as HTMLElement).closest('a[href]');
                            if (!link) return;
                            e.preventDefault();
                            const url = link.getAttribute('href') ?? '';
                            if (/^https?:/i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
                        }}
                    />
                )}

                {(state.phase === 'checking' || state.phase === 'installing') && <div className="upd-bar upd-endless" role="progressbar" />}
                {state.phase === 'downloading' && (
                    <>
                        <div className="upd-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                            <span style={{ width: `${percent}%` }} />
                        </div>
                        <p className="upd-note">
                            {state.total ? `${percent}% · ${mb(state.received)} of ${mb(state.total)}` : mb(state.received)}. You can close this and keep working.
                        </p>
                    </>
                )}
                {state.phase === 'ready' && <p className="upd-note">DLWAY saves your open files, closes and starts again. Running terminals and Python runs stop.</p>}
                {state.message && <p className="upd-error">{state.message}</p>}

                <footer>
                    <label>
                        <input
                            type="checkbox"
                            checked={auto}
                            onChange={(e) => {
                                localStorage.setItem(AUTO_CHECK_KEY, e.target.checked ? '1' : '0');
                                setAuto(e.target.checked);
                            }}
                        />
                        Check automatically once a day
                    </label>
                    <label title="Your version, system and package type with a random id. Nothing about your files or projects.">
                        <input
                            type="checkbox"
                            checked={share}
                            onChange={(e) => {
                                setSharingInstallCount(e.target.checked);
                                setShare(e.target.checked);
                                if (e.target.checked) void sendInstallPing();
                            }}
                        />
                        Share anonymous install count
                    </label>
                    <div className="upd-buttons">
                        {state.phase === 'error' && (
                            <>
                                <button type="button" className="upd-button" onClick={() => window.open(DOWNLOAD_PAGE, '_blank', 'noopener,noreferrer')}>
                                    Download from the website
                                </button>
                                <button type="button" className="upd-button upd-primary" onClick={() => void checkForUpdates()}>
                                    Try again
                                </button>
                            </>
                        )}
                        {['latest', 'checking'].includes(state.phase) && (
                            <button type="button" className="upd-button" onClick={closeUpdate}>
                                Close
                            </button>
                        )}
                        {state.phase === 'downloading' && (
                            <button type="button" className="upd-button" onClick={closeUpdate}>
                                Hide
                            </button>
                        )}
                        {state.phase === 'available' && (
                            <>
                                <button type="button" className="upd-button" onClick={closeUpdate}>
                                    Later
                                </button>
                                <button type="button" className="upd-button upd-primary" autoFocus onClick={() => void downloadUpdate()}>
                                    Download update
                                </button>
                            </>
                        )}
                        {state.phase === 'ready' && (
                            <>
                                <button type="button" className="upd-button" onClick={closeUpdate}>
                                    Later
                                </button>
                                <button type="button" className="upd-button upd-primary" autoFocus onClick={() => void installUpdate()}>
                                    Restart and update
                                </button>
                            </>
                        )}
                    </div>
                </footer>
            </div>
        </div>
    );
};

export default UpdateDialog;
