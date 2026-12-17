import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initMonaco } from './monaco_setup';
import { guardFileDrop } from './infrastructure/dnd/guardFileDrop';
import { hydrate as hydrateUiSettings } from './infrastructure/SettingsRepository';
import { initUiScale } from './application/layout/uiScale';
import { installAppDialogs } from './application/ui/appDialogs';

// The interface size chosen in Settings, before anything is drawn.
initUiScale();

// Messages in DLWAY's own dialog, not the operating system's (application/ui/appDialogs.ts).
installAppDialogs();

initMonaco();

// Load ui_settings.json into the in-memory settings cache (and run the
// one-time localStorage migration) before panels read preferences.
void hydrateUiSettings();

// A file dropped where nothing takes it must not open in place of the app.
guardFileDrop();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>,
);
