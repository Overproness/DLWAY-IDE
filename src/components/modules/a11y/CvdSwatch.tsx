// Renders a foreground/background swatch pair, optionally run through a
// CVD (color vision deficiency) simulation matrix — informative only, per
// plan §3's "[simulate deuteranopia]" control.

import React from 'react';
import { hexToRgb, rgbToHex, simulateCvd, type CvdType } from '../../../application/modules/a11y/service';

export interface CvdSwatchProps {
    fg: string;
    bg: string;
    cvd: CvdType;
    size?: number;
}

const CvdSwatch: React.FC<CvdSwatchProps> = ({ fg, bg, cvd, size = 28 }) => {
    const fgShown = cvd === 'none' ? fg : rgbToHex(simulateCvd(hexToRgb(fg), cvd));
    const bgShown = cvd === 'none' ? bg : rgbToHex(simulateCvd(hexToRgb(bg), cvd));

    return (
        <div
            title={`${fgShown} on ${bgShown}${cvd !== 'none' ? ` (simulated: ${cvd})` : ''}`}
            style={{
                width: size,
                height: size,
                borderRadius: 4,
                background: bgShown,
                border: `3px solid ${fgShown}`,
                flexShrink: 0,
            }}
        />
    );
};

export default CvdSwatch;
