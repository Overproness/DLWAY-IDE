import { invoke } from '../../tauri_bridge';
import type { IPerfHubRepository, PerfHubReport } from '../../domain/modules/perfHub';

export const perfHubRepository: IPerfHubRepository = {
    report(root: string) {
        return invoke<PerfHubReport>('perfhub_report', { root });
    },
};
