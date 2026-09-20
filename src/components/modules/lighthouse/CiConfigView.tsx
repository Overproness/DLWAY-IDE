// CI Config tab: .lighthouserc.json + a GitHub Actions workflow, preview
// + write. Defaults to the filesystem upload target (no public upload);
// opting into temporary-public-storage shows an explicit warning, since
// that publishes the report publicly.

import React, { useMemo, useState } from 'react';
import { lighthouseRepository } from '../../../infrastructure/modules/lighthouse';
import { buildLighthouseRc, buildGithubWorkflow, type UploadTarget } from '../../../application/modules/lighthouse/service';

export interface CiConfigViewProps {
    root: string;
    urls: string[];
}

const CiConfigView: React.FC<CiConfigViewProps> = ({ root, urls }) => {
    const [uploadTarget, setUploadTarget] = useState<UploadTarget>('filesystem');
    const [message, setMessage] = useState('');

    const rc = useMemo(() => buildLighthouseRc({ urls: urls.length > 0 ? urls : ['http://localhost:5173'], uploadTarget }), [urls, uploadTarget]);
    const workflow = useMemo(() => buildGithubWorkflow(), []);

    const write = async () => {
        try {
            const written = await lighthouseRepository.writeCi(root, [
                { path: '.lighthouserc.json', content: rc },
                { path: '.github/workflows/lighthouse.yml', content: workflow },
            ]);
            setMessage(`Wrote ${written.join(', ')}`);
        } catch (e) {
            setMessage(String(e));
        } finally {
            setTimeout(() => setMessage(''), 3000);
        }
    };

    return (
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, height: '100%', overflowY: 'auto' }}>
            <label style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
                Upload target
                <select className="settings-select" value={uploadTarget} onChange={(e) => setUploadTarget(e.target.value as UploadTarget)}>
                    <option value="filesystem">filesystem (no upload)</option>
                    <option value="temporary-public-storage">temporary-public-storage</option>
                </select>
            </label>
            {uploadTarget === 'temporary-public-storage' && (
                <div style={{ fontSize: 11, color: 'var(--color-accent-yellow)' }}>
                    ⚠ temporary-public-storage uploads your Lighthouse report to a publicly accessible URL. Use filesystem if the report shouldn't be public.
                </div>
            )}

            <div>
                <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>.lighthouserc.json</div>
                <pre style={{ fontSize: 11, fontFamily: 'var(--font-mono)', background: 'var(--color-surface-raised)', padding: 8, borderRadius: 'var(--radius-md)', overflow: 'auto', maxHeight: 220 }}>
                    {rc}
                </pre>
            </div>
            <div>
                <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>.github/workflows/lighthouse.yml</div>
                <pre style={{ fontSize: 11, fontFamily: 'var(--font-mono)', background: 'var(--color-surface-raised)', padding: 8, borderRadius: 'var(--radius-md)', overflow: 'auto', maxHeight: 220 }}>
                    {workflow}
                </pre>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button type="button" className="settings-button success" onClick={write}>
                    Write files
                </button>
                {message && <span style={{ fontSize: 11 }}>{message}</span>}
            </div>
        </div>
    );
};

export default CiConfigView;
