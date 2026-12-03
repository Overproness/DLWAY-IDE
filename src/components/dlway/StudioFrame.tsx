// The DLWAY Studio, in its own frame so its styles and the IDE's cannot touch each other. It is loaded
// quietly shortly after the IDE starts, so the first module opens without a wait, and kept, hidden, while
// other tabs are active, so imports and training keep running. Until a module is opened the frame only
// holds code: it does not read or write anything in the project.
import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../../store';
import { ideBridge, syncStudioFrame } from '../../application/studio/ideBridge';

/** Long enough for the IDE to finish its own start-up first. */
const WARM_AFTER_MS = 1500;

const StudioFrame: React.FC = () => {
    const activeIsStudio = useStore((state) => state.tabs.find((t) => t.id === state.activeTabId)?.type === 'studio');
    const anyStudioTab = useStore((state) => state.tabs.some((t) => t.type === 'studio'));
    const [created, setCreated] = useState(false);
    const frame = useRef<HTMLIFrameElement>(null);

    useEffect(() => {
        if (!anyStudioTab) return;
        setCreated(true);
        // A frame still loading asks isStudioOpen() itself when it is ready.
        frame.current?.contentWindow?.__dlwayStudio?.activate();
    }, [anyStudioTab]);

    useEffect(() => {
        const timer = window.setTimeout(() => setCreated(true), WARM_AFTER_MS);
        return () => window.clearTimeout(timer);
    }, []);

    useEffect(() => {
        window.__dlwayDesktop = ideBridge;
        return syncStudioFrame(() => frame.current?.contentWindow?.__dlwayStudio);
    }, []);

    // Re-assert the view when the frame comes back into focus (it may have navigated on its own).
    useEffect(() => {
        if (!activeIsStudio) return;
        frame.current?.contentWindow?.__dlwayStudio?.navigate(ideBridge.getView());
        frame.current?.focus();
    }, [activeIsStudio]);

    if (!created) return null;
    return (
        <iframe
            ref={frame}
            title="DLWAY Studio"
            src="studio.html"
            style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                border: 0,
                display: activeIsStudio ? 'block' : 'none',
                zIndex: 1,
            }}
        />
    );
};

export default StudioFrame;
