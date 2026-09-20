// Live preview pane — an iframe pointed at the Phase-0 preview server's
// served URL. Serving/stopping the server is owned by the panel (so it can
// stop it on close); this component only renders the iframe itself.

import React from 'react';

export interface ReportPreviewProps {
    url: string | null;
    loading: boolean;
}

const ReportPreview: React.FC<ReportPreviewProps> = ({ url, loading }) => {
    if (loading || !url) {
        return (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: 0.5, fontSize: 12 }}>
                {loading ? 'Rendering preview…' : 'No preview yet.'}
            </div>
        );
    }
    return <iframe src={url} title="Report preview" style={{ flex: 1, width: '100%', border: 'none', background: '#fff' }} />;
};

export default ReportPreview;
