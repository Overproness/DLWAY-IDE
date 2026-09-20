// Adapter for the Dependency Scanner (SCA) — the only place that talks to
// Tauri for sca_* commands. Shared findings/job-runner commands go
// through findings.ts / moduleJobs.ts instead.

import { invoke } from '../../tauri_bridge';
import type { DcStatus, IScaRepository, LicenseInventory, ScaDetection, ScanSnapshot, ScaSummary } from '../../domain/modules/sca';

export const scaRepository: IScaRepository = {
    detect(root: string): Promise<ScaDetection> {
        return invoke<ScaDetection>('sca_detect', { root });
    },
    scan(root: string): Promise<ScaSummary> {
        return invoke<ScaSummary>('sca_scan', { root });
    },
    licenses(root: string): Promise<LicenseInventory> {
        return invoke<LicenseInventory>('sca_licenses', { root });
    },
    dcStatus(): Promise<DcStatus> {
        return invoke<DcStatus>('sca_dc_status', {});
    },
    dcParse(root: string, reportPath: string): Promise<number> {
        return invoke<number>('sca_dc_parse', { root, reportPath });
    },
    snapshots(root: string): Promise<ScanSnapshot[]> {
        return invoke<ScanSnapshot[]>('sca_snapshots', { root });
    },
};
