// Adapter for the NIST Compliance Tool — the only place that talks to
// Tauri for nist_* commands.

import { invoke } from '../../tauri_bridge';
import type { CrosswalkResult, INistRepository, NistAssessment, NistProfile, NistReportModel, PoamRow } from '../../domain/modules/nist';

export const nistRepository: INistRepository = {
    assess(root: string, framework: string, baseline: string): Promise<NistAssessment> {
        return invoke<NistAssessment>('nist_assess', { root, framework, baseline });
    },
    crosswalk(controlId: string): Promise<CrosswalkResult> {
        return invoke<CrosswalkResult>('nist_crosswalk', { controlId });
    },
    poamGet(root: string): Promise<PoamRow[]> {
        return invoke<PoamRow[]>('nist_poam_get', { root });
    },
    poamSave(root: string, rows: PoamRow[]): Promise<void> {
        return invoke<void>('nist_poam_save', { root, rows });
    },
    report(root: string): Promise<NistReportModel> {
        return invoke<NistReportModel>('nist_report', { root });
    },
    profileGet(root: string): Promise<NistProfile> {
        return invoke<NistProfile>('nist_profile_get', { root });
    },
    profileSave(root: string, profile: NistProfile): Promise<void> {
        return invoke<void>('nist_profile_save', { root, profile });
    },
};
