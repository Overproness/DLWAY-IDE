// "Help: Report Issue" (docs/native-port/15 item 6): a report with the version, the system and the end of the log
// opens as an editor tab for the person to read and edit, and the project's issue page opens with it filled in.
// Nothing is sent by DLWAY.
import { useStore } from '../../store';
import type { EditorTab } from '../../store/types';
import { logsTail } from '../../infrastructure/editor/diagnosticsRepository';
import { version as APP_VERSION } from '../../../package.json';

const ISSUES = 'https://github.com/Overproness/DLWAY-IDE/issues/new';

export async function reportIssue(): Promise<void> {
    const log = await logsTail(60).catch(() => '');
    const report = [
        '## What happened',
        '',
        '(Describe what you did and what you expected.)',
        '',
        '## System',
        '',
        `- DLWAY ${APP_VERSION}`,
        `- ${navigator.userAgent}`,
        '',
        '## End of the log (check it holds nothing private before sending)',
        '',
        '```',
        log || '(empty)',
        '```',
        '',
    ].join('\n');
    const id = `tab-report-${Date.now()}`;
    const tab: EditorTab = { id, filename: 'Report Issue.md', path: `untitled:Report Issue ${new Date().toISOString().slice(0, 19)}.md`, content: report, isModified: false, language: 'markdown' };
    useStore.setState((s) => ({ tabs: [...s.tabs, tab], activeTabId: id }));
    const body = encodeURIComponent(report.length > 6000 ? `${report.slice(0, 6000)}\n…(cut; paste the rest from the tab in DLWAY)` : report);
    window.open(`${ISSUES}?title=${encodeURIComponent('')}&body=${body}`, '_blank', 'noopener,noreferrer');
}
