// Adapter for the Compliance Report Generator — the only place that talks
// to Tauri for report_* commands.

import { invoke } from '../../tauri_bridge';
import type { Branding, IComplianceReportsRepository, ReportConfig, ReportModel, ReportWriteResult } from '../../domain/modules/complianceReports';

export const complianceReportsRepository: IComplianceReportsRepository = {
    buildModel(root: string, config: ReportConfig): Promise<ReportModel> {
        return invoke<ReportModel>('report_build_model', { root, config });
    },
    write(root: string, path: string, html: string): Promise<ReportWriteResult> {
        return invoke<ReportWriteResult>('report_write', { root, path, html });
    },
    configGet(root: string): Promise<ReportConfig> {
        return invoke<ReportConfig>('report_config_get', { root });
    },
    configSave(root: string, config: ReportConfig): Promise<void> {
        return invoke<void>('report_config_save', { root, config });
    },
    brandingGet(root: string): Promise<Branding> {
        return invoke<Branding>('report_branding_get', { root });
    },
    brandingSave(root: string, branding: Branding): Promise<void> {
        return invoke<void>('report_branding_save', { root, branding });
    },
};
