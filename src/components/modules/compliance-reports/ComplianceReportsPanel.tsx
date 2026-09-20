// Compliance Report Generator panel — turns findings + assessments from
// the other compliance modules into a professional, self-contained
// HTML report (with a native "Print to PDF" path via the browser's own
// print dialog — no bundled Chromium/headless renderer). See
// catalog/plans/22-compliance-reports.md.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { complianceReportsRepository } from '../../../infrastructure/modules/complianceReports';
import { previewServerRepository } from '../../../infrastructure/modules/previewServer';
import { fileRepository } from '../../../infrastructure/editor/TauriFileRepository';
import { buildReportHtml, defaultReportFileName } from '../../../application/modules/complianceReports/service';
import { DEFAULT_BRANDING, type Branding, type ReportConfig, type ReportModel } from '../../../domain/modules/complianceReports';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from '../ModulePanelShell';
import ConfigRail from './ConfigRail';
import BrandingForm from './BrandingForm';
import ReportPreview from './ReportPreview';

const MODULE_ID = 'compliance-reports';
const DEFAULT_CONFIG: ReportConfig = { template: 'security-audit', sources: ['owasp-top10', 'dependency-check-sca'], sections: ['summary', 'charts', 'findings'], scope_label: 'workspace' };

const ComplianceReportsPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [config, setConfig] = useState<ReportConfig>(DEFAULT_CONFIG);
    const [branding, setBranding] = useState<Branding>(DEFAULT_BRANDING);
    const [model, setModel] = useState<ReportModel | null>(null);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [exportStatus, setExportStatus] = useState<string | null>(null);
    const lastHtmlRef = useRef<string | null>(null);
    const serverIdRef = useRef<string | null>(null);

    useEffect(() => {
        if (!open || !activeRoot) return;
        complianceReportsRepository.configGet(activeRoot).then(setConfig).catch(() => {});
        complianceReportsRepository.brandingGet(activeRoot).then(setBranding).catch(() => {});
    }, [open, activeRoot]);

    const stopPreviewServer = useCallback(() => {
        if (serverIdRef.current) {
            previewServerRepository.stop(serverIdRef.current).catch(() => {});
            serverIdRef.current = null;
        }
    }, []);

    useEffect(() => stopPreviewServer, [stopPreviewServer]);

    const refreshPreview = useCallback(async () => {
        if (!activeRoot) return;
        setLoading(true);
        setError(null);
        try {
            const builtModel = await complianceReportsRepository.buildModel(activeRoot, config);
            setModel(builtModel);
            const html = buildReportHtml(builtModel, branding);
            lastHtmlRef.current = html;

            const previewDir = `${activeRoot}/.dlway/modules/${MODULE_ID}/preview`;
            await fileRepository.write(`${previewDir}/index.html`, html);

            stopPreviewServer();
            const handle = await previewServerRepository.serveDir(previewDir, activeRoot);
            serverIdRef.current = handle.server_id;
            setPreviewUrl(`${handle.url}?t=${Date.now()}`);
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }, [activeRoot, config, branding, stopPreviewServer]);

    const saveConfig = useCallback(
        (next: ReportConfig) => {
            setConfig(next);
            if (activeRoot) complianceReportsRepository.configSave(activeRoot, next).catch((e) => setError(String(e)));
        },
        [activeRoot],
    );

    const saveBranding = useCallback(
        (next: Branding) => {
            setBranding(next);
            if (activeRoot) complianceReportsRepository.brandingSave(activeRoot, next).catch((e) => setError(String(e)));
        },
        [activeRoot],
    );

    const exportHtml = useCallback(async () => {
        if (!activeRoot || !lastHtmlRef.current) return;
        try {
            const result = await complianceReportsRepository.write(activeRoot, defaultReportFileName(config.template), lastHtmlRef.current);
            setExportStatus(`Exported to ${result.path}`);
        } catch (e) {
            setExportStatus(`Export failed: ${String(e)}`);
        }
    }, [activeRoot, config.template]);

    const printToPdf = useCallback(() => {
        if (!previewUrl) return;
        const win = window.open(previewUrl, '_blank');
        win?.addEventListener('load', () => win.print());
    }, [previewUrl]);

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Compliance Reports"
            codicon="file-pdf"
            status={model ? `${model.title} · ${model.sections.length} sections` : undefined}
            actions={
                <>
                    <button type="button" className="settings-button success" disabled={loading} onClick={refreshPreview}>
                        {loading ? 'Rendering…' : 'Refresh preview'}
                    </button>
                    <button type="button" className="settings-button" disabled={!model} onClick={exportHtml}>
                        Export HTML
                    </button>
                    <button type="button" className="settings-button" disabled={!previewUrl} onClick={printToPdf}>
                        Print to PDF
                    </button>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="file-pdf" message="Open a folder to use the Compliance Report Generator." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', overflow: 'hidden' }}>
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <ConfigRail config={config} onChange={saveConfig} />
                        <BrandingForm branding={branding} onChange={saveBranding} />
                    </div>
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, position: 'relative' }}>
                        {loading && <PanelSpinner />}
                        {!model && !loading && <PanelEmptyState codicon="file-pdf" message="Configure a template and scope, then Refresh preview." action={{ label: 'Refresh preview', onClick: refreshPreview }} />}
                        {model && <ReportPreview url={previewUrl} loading={loading} />}
                        {exportStatus && <div style={{ padding: '4px 10px', fontSize: 10, opacity: 0.7, borderTop: '1px solid var(--color-border)' }}>{exportStatus}</div>}
                    </div>
                </div>
            )}
        </ModulePanelShell>
    );
};

export default ComplianceReportsPanel;
