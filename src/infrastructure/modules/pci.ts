// Adapter for the PCI-DSS Auditor — the only place that talks to Tauri
// for pci_* commands.

import { invoke } from '../../tauri_bridge';
import type { EvidenceScanResult, IPciRepository, PciAssessment, ReportModel } from '../../domain/modules/pci';

export const pciRepository: IPciRepository = {
    scanEvidence(root: string): Promise<EvidenceScanResult> {
        return invoke<EvidenceScanResult>('pci_scan_evidence', { root });
    },
    assessmentGet(root: string): Promise<PciAssessment> {
        return invoke<PciAssessment>('pci_assessment_get', { root });
    },
    assessmentSave(root: string, assessment: PciAssessment): Promise<void> {
        return invoke<void>('pci_assessment_save', { root, assessment });
    },
    applyEvidence(root: string): Promise<number> {
        return invoke<number>('pci_apply_evidence', { root });
    },
    report(root: string, saqType: string): Promise<ReportModel> {
        return invoke<ReportModel>('pci_report', { root, saqType });
    },
};
