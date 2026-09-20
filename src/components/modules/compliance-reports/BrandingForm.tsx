// Branding fields: org name, logo (file -> data-URI, client-side via
// FileReader — no backend round-trip needed), primary color, and
// classification/footer (see plan §3's "BRANDING: org/logo/…").

import React, { useRef, useState } from 'react';
import type { Branding } from '../../../domain/modules/complianceReports';

export interface BrandingFormProps {
    branding: Branding;
    onChange: (branding: Branding) => void;
}

const MAX_LOGO_BYTES = 200 * 1024; // 200KB — bounded data-URI, no downscaling pipeline in v1

const BrandingForm: React.FC<BrandingFormProps> = ({ branding, onChange }) => {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [logoError, setLogoError] = useState<string | null>(null);

    const pickLogo = () => fileInputRef.current?.click();

    const onFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > MAX_LOGO_BYTES) {
            setLogoError(`Logo too large (${Math.round(file.size / 1024)}KB) — keep it under ${MAX_LOGO_BYTES / 1024}KB.`);
            return;
        }
        setLogoError(null);
        const reader = new FileReader();
        reader.onload = () => onChange({ ...branding, logo_data_uri: String(reader.result) });
        reader.readAsDataURL(file);
    };

    return (
        <div style={{ padding: 12, borderTop: '1px solid var(--color-border)', fontSize: 11 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Branding</div>
            <label style={{ display: 'block', marginBottom: 6 }}>
                Organization
                <input className="settings-input" style={{ width: '100%' }} value={branding.org} onChange={(e) => onChange({ ...branding, org: e.target.value })} />
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                {branding.logo_data_uri && <img src={branding.logo_data_uri} alt="logo preview" style={{ height: 28 }} />}
                <button type="button" className="settings-button" onClick={pickLogo}>
                    {branding.logo_data_uri ? 'Change logo' : 'Pick logo'}
                </button>
                {branding.logo_data_uri && (
                    <button type="button" className="settings-button" onClick={() => onChange({ ...branding, logo_data_uri: null })}>
                        Remove
                    </button>
                )}
                <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onFileSelected} />
            </div>
            {logoError && <div style={{ color: 'var(--color-accent-red, #f87171)', marginBottom: 6 }}>{logoError}</div>}
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                Primary color
                <input type="color" value={branding.primary_color} onChange={(e) => onChange({ ...branding, primary_color: e.target.value })} />
            </label>
            <label style={{ display: 'block', marginBottom: 6 }}>
                Classification
                <input className="settings-input" style={{ width: '100%' }} value={branding.classification ?? ''} onChange={(e) => onChange({ ...branding, classification: e.target.value || null })} placeholder="e.g. Confidential" />
            </label>
            <label style={{ display: 'block' }}>
                Footer
                <input className="settings-input" style={{ width: '100%' }} value={branding.footer ?? ''} onChange={(e) => onChange({ ...branding, footer: e.target.value || null })} />
            </label>
        </div>
    );
};

export default BrandingForm;
