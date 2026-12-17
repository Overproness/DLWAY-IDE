// The desktop app's guided tour and getting-started guide: the same screens the Web Studio shows (lib/tour), with the
// workbench's parts to point at. It shows once, after the first-run setup; Help -> Take the Tour replays it.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Guide from '../../studio/vendor/lib/tour/Guide';
import Tour from '../../studio/vendor/lib/tour/Tour';
import type { GuideItem, TourStep, Welcome } from '../../studio/vendor/lib/tour/types';
import { useStore } from '../../store';
import { shouldShowFirstRun } from '../../application/onboarding/firstRun';
import { doneMarks, FIRST_RUN_CLOSED_EVENT, GUIDE_EVENT, markDone, markTourSeen, TOUR_EVENT, tourSeen } from '../../application/onboarding/tour';
import { newNotebook } from '../../application/notebook/notebookCommands';
import { openStudioModule } from '../../application/studio/studioViews';

const run = (command: string) => (window as any).executeCommand?.(command);
const module = (id: string) => `[data-dlway-module="${id}"]`;
const view = (title: string) => `#activity-bar .activity-item[data-title^="${title}"]`;

const STEPS: TourStep[] = [
    {
        id: 'files',
        title: 'A project is a folder',
        body: 'Open any folder, or make a new project. Data, model designs, runs and dashboards are kept inside it, so copying the folder takes everything.',
        points: ['File → Open Folder or New Project', 'Search, Git and Run and Debug sit below'],
        target: view('Explorer'),
    },
    {
        id: 'command',
        title: 'Every command in one place',
        body: 'Press Ctrl+Shift+P for commands and Ctrl+P for files. The keys are VS Code’s.',
        target: '.command-center .command-box',
    },
    {
        id: 'code',
        title: 'Code and Jupyter notebooks',
        body: 'A real editor with language servers, a debugger and terminals. Notebooks open as cells and run in your project’s Python, with completion and formatting.',
        points: ['Shift+Enter runs a cell', 'Press ? in a notebook for all its keys'],
        target: view('Explorer'),
        action: { label: 'New notebook', run: () => void newNotebook() },
    },
    {
        id: 'python',
        title: 'Python, managed for you',
        body: 'DLWAY finds your environments or makes one in the project, downloading Python if need be. It never installs into an environment you made without asking.',
        target: module('python'),
    },
    {
        id: 'data',
        title: 'Bring in your data',
        body: 'The Data Hub imports files of any size from disk and keeps a version of every change. A native DuckDB engine does the querying.',
        target: module('data'),
    },
    {
        id: 'prepflow',
        title: 'Clean and prepare it visually',
        body: 'Connect steps on a canvas: fill missing values, encode categories, scale numbers, balance classes.',
        target: module('prepflow'),
    },
    {
        id: 'model',
        title: 'Design and train a model',
        body: 'Draw the network and train it with PyTorch on your NVIDIA GPU when there is one, or with TensorFlow.js in the window.',
        target: module('model'),
    },
    {
        id: 'dashboard',
        title: 'Show what you found',
        body: 'Drag fields onto charts and build dashboards that update together.',
        target: module('dashboard'),
    },
    {
        id: 'deploy',
        title: 'Ship it',
        body: 'Turn a trained model into a web page, a Streamlit or Gradio app, or a REST API, checked before it leaves.',
        target: module('deploy'),
    },
    {
        id: 'agent',
        title: 'An agent, if you want one',
        body: 'It reads your project, edits files, runs commands and uses the Studio’s tools, with checkpoints to undo. Use a local model or your own API key.',
        target: '.right-sidebar-container',
    },
    {
        id: 'guide',
        title: 'Come back whenever you like',
        body: 'Help → Getting Started keeps a checklist, and Help → Take the Tour replays this.',
        target: '.status-bar',
    },
];

const IdeTour: React.FC = () => {
    const [tour, setTour] = useState(false);
    const [guide, setGuide] = useState(false);
    const root = useStore((s) => s.activeRoot);
    const tabs = useStore((s) => s.tabs);
    const messages = useStore((s: any) => s.agentMessages?.length ?? 0);

    // What has been tried, kept from the moment it is, so closing a tab does not untick it.
    useEffect(() => {
        for (const tab of tabs) {
            if (tab.type === 'notebook') markDone('notebook');
            if (tab.studioView) markDone(tab.studioView);
        }
        if (root) markDone('folder');
        if (messages > 0) markDone('agent');
    }, [tabs, root, messages]);

    useEffect(() => {
        let timer: number | undefined;
        const offer = () => {
            if (!tourSeen()) timer = window.setTimeout(() => setTour(true), 800);
        };
        const onTour = () => {
            setGuide(false);
            setTour(true);
        };
        const onGuide = () => setGuide(true);
        // After the first-run setup on a new computer; at once for someone who set up before there was a tour.
        if (!shouldShowFirstRun()) offer();
        window.addEventListener(FIRST_RUN_CLOSED_EVENT, offer);
        window.addEventListener(TOUR_EVENT, onTour);
        window.addEventListener(GUIDE_EVENT, onGuide);
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener(FIRST_RUN_CLOSED_EVENT, offer);
            window.removeEventListener(TOUR_EVENT, onTour);
            window.removeEventListener(GUIDE_EVENT, onGuide);
        };
    }, []);

    const close = useCallback(() => {
        markTourSeen();
        setTour(false);
    }, []);
    const closeGuide = useCallback(() => setGuide(false), []);

    const welcome = useMemo<Welcome>(
        () => ({
            title: 'Welcome to DLWAY Desktop',
            body: 'From raw data to a trained model and the app that serves it, on your own computer. Pick any stop, or take the two minute tour.',
            stations: [
                { label: 'Code', hint: 'Editor and notebooks', step: 'code' },
                { label: 'Data', hint: 'Import and version it', step: 'data' },
                { label: 'Prepare', hint: 'Clean it on a canvas', step: 'prepflow' },
                { label: 'Train', hint: 'PyTorch on your GPU', step: 'model' },
                { label: 'Analyse', hint: 'Charts and dashboards', step: 'dashboard' },
                { label: 'Deploy', hint: 'Apps and APIs', step: 'deploy' },
            ],
            action: root ? undefined : { label: 'Open a folder', run: () => run('explorer.openFolder') },
        }),
        [root],
    );

    if (tour) return <Tour host="ide" steps={STEPS} welcome={welcome} onClose={close} />;
    if (!guide) return null;

    const done = doneMarks();
    const item = (id: string, title: string, hint: string, go: () => void): GuideItem => ({ id, title, hint, go, done: done.has(id) || (id === 'folder' && !!root) });
    const items = [
        item('folder', 'Open a folder or make a project', 'File → New Project has complete examples', () => run('explorer.openFolder')),
        item('notebook', 'Try a notebook', 'Run a cell with Shift+Enter', () => void newNotebook()),
        item('data', 'Add a dataset', 'Data Hub: CSV, Parquet, images and more', () => openStudioModule('data')),
        item('prepflow', 'Prepare it', 'Steps on a canvas in PrepFlow', () => openStudioModule('prepflow')),
        item('model', 'Train a model', 'Model Builder, on your GPU', () => openStudioModule('model')),
        item('dashboard', 'Build a dashboard', 'Drag fields onto a chart', () => openStudioModule('dashboard')),
        item('deploy', 'Deploy something', 'A page, app or API', () => openStudioModule('deploy')),
        item('agent', 'Ask the agent', 'It can do any of the above with you', () => useStore.getState().openChatPanel?.()),
    ];

    return (
        <Guide
            host="ide"
            items={items}
            onClose={closeGuide}
            onReplay={() => {
                setGuide(false);
                setTour(true);
            }}
            extra={[
                { label: 'Run setup again', run: () => run('dlway.setup.firstRun') },
                { label: 'Help', run: () => run('dlway.help.open') },
            ]}
        />
    );
};

export default IdeTour;
