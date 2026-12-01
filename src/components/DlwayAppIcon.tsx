import React, { useId } from 'react';

// The DLWAY app icon, inlined from brand/extracted artwork/dlway-app-icon.svg.

const DlwayAppIcon: React.FC<{ size: number }> = ({ size }) => {
    const gradientId = `dlway-icon-${useId().replace(/:/g, '')}`;
    return (
        <svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden>
            <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#7C48F9" />
                    <stop offset="1" stopColor="#B84AEB" />
                </linearGradient>
            </defs>
            <rect width="1024" height="1024" rx="229.07" fill={`url(#${gradientId})`} />
            <path
                transform="translate(264.19 221.2) scale(5.46796)"
                d="M45.32 -3 L90.64 100 L67.7 100 L45.32 49.14 L22.94 100 L17.37 100 L51.38 18 L13.22 100 L9.72 100 L43.73 18 L5.57 100 L0 100 Z"
                fill="#FFFFFF"
            />
        </svg>
    );
};

export default DlwayAppIcon;
