// Must be the first import of the Studio frame: later modules call fetch and Tauri as they load.
import { installApiRouter } from './api/router';
import { registerAiRoutes } from './api/ai';
import { registerDatabaseRoutes } from './api/database';
import { registerKaggleRoutes } from './api/kaggle';
import { registerHuggingFaceRoutes } from './api/huggingface';
import { hostIde } from './bridge';
import { installDownloadCapture } from './platform/downloads';
import { guardFileDrop } from '../../infrastructure/dnd/guardFileDrop';
import { installFileAccess } from './platform/fs';
import { watchDatabaseWrites } from './platform/records';
import { installPythonWorker } from './platform/python/pyodideWorker';

// Tauri gives the frame a bridge of its own, with read-only properties, and Rust sends channel messages and
// events to the IDE window only. So `@tauri-apps/api/core`, `.../event` and `plugin-dialog` are replaced in this
// frame by shims (desktop/shims/tauri-*.ts) that call the IDE window's bridge, `window.parent.__dlwayTauri`.

// The web's ThemeProvider reads its preference from localStorage when it mounts.
const kind = hostIde()?.getThemeKind() ?? 'dark';
localStorage.setItem('dlway-theme', kind);
document.documentElement.classList.remove('light', 'dark');
document.documentElement.classList.add(kind);

installFileAccess();
watchDatabaseWrites();
guardFileDrop();
installDownloadCapture();
installPythonWorker();
installApiRouter();
registerKaggleRoutes();
registerHuggingFaceRoutes();
registerDatabaseRoutes();
registerAiRoutes();
// The Studio's AI uses the IDE's AI set-up (docs/native-port/14 step 1); its keys stay in the system keychain (13 step 3).
void import('./host/aiSettings').then(({ syncAiFromIde }) => syncAiFromIde());
