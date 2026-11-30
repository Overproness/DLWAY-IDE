// Generic mount point for whichever native module panel is currently open.
// Replaces a hardcoded per-module import in Workbench.tsx: every module
// panel registers itself in modulePanels.tsx and this host renders it.

import React, { useEffect } from 'react';
import { useStore } from '../../store';
import { MODULE_PANELS } from './modulePanels';
import { showToast } from '../ToastManager';
import { useOpenOnPortableLink } from '../../application/modules/portable/useOpenOnLink';

const ActiveModulePanelHost: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const setActiveModulePanel = useStore((s) => s.setActiveModulePanel);

    useOpenOnPortableLink();

    const meta = activeModulePanel ? MODULE_PANELS[activeModulePanel] : undefined;

    useEffect(() => {
        if (activeModulePanel && !meta) {
            showToast(`Module panel "${activeModulePanel}" is not available in this build`, 'error');
            setActiveModulePanel(null);
        }
    }, [activeModulePanel, meta, setActiveModulePanel]);

    if (!meta) return null;
    const { Component } = meta;
    return <Component />;
};

export default ActiveModulePanelHost;
