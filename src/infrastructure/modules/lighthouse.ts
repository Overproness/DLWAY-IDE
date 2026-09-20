import { invoke } from '../../tauri_bridge';
import type { CiFile, ILighthouseRepository, LhCapabilities, LhFormFactor, LhRun } from '../../domain/modules/lighthouse';

export const lighthouseRepository: ILighthouseRepository = {
    detect(root: string) {
        return invoke<LhCapabilities>('lhci_detect', { root });
    },
    parseReport(path: string, formFactor: LhFormFactor) {
        return invoke<LhRun>('lhci_parse_report', { path, formFactor });
    },
    runs(root: string) {
        return invoke<LhRun[]>('lhci_runs', { root });
    },
    runSave(root: string, run: LhRun) {
        return invoke<void>('lhci_run_save', { root, run });
    },
    writeCi(root: string, files: CiFile[]) {
        return invoke<string[]>('lhci_write_ci', { root, files });
    },
};
