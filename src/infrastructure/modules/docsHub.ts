import { invoke } from '../../tauri_bridge';
import type { DocsHubReport, IDocsHubRepository } from '../../domain/modules/docsHub';

export const docsHubRepository: IDocsHubRepository = {
    report(root: string) {
        return invoke<DocsHubReport>('docshub_report', { root });
    },
};
