// 10-cell OWASP Top 10 coverage board — count + status glyph per category,
// click a cell to filter (see plan §3 "each cell: category, count, click
// filters"). A06 gets a "run Dependency-Check" hand-off CTA instead of a
// count, since this module only ships a tiny bundled seed, not a real CVE
// database.

import React from 'react';
import { coverageByCategory, categoryMeta } from '../../../application/modules/owasp/service';
import type { Finding } from '../../../domain/modules/findings';

export interface CoverageBoardProps {
    findings: Finding[];
    activeCategory: string | null;
    onSelectCategory: (category: string | null) => void;
    a06Available: boolean;
    onInstallDependencyCheck?: () => void;
}

const CoverageBoard: React.FC<CoverageBoardProps> = ({ findings, activeCategory, onSelectCategory, a06Available, onInstallDependencyCheck }) => {
    const cells = coverageByCategory(findings);

    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 10px', borderBottom: '1px solid var(--color-border)' }}>
            {cells.map((cell) => {
                const isA06 = cell.category === 'A06';
                const isActive = activeCategory === cell.category;
                const hit = cell.count > 0;
                return (
                    <button
                        key={cell.category}
                        type="button"
                        className="settings-button"
                        title={categoryMeta(cell.category)?.title}
                        onClick={() => {
                            if (isA06 && !a06Available) {
                                onInstallDependencyCheck?.();
                                return;
                            }
                            onSelectCategory(isActive ? null : cell.category);
                        }}
                        style={{
                            fontSize: 10,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            background: isActive ? 'var(--color-active)' : 'transparent',
                            border: isActive ? '1px solid var(--color-border-focus)' : '1px solid var(--color-border)',
                        }}
                    >
                        <span style={{ fontWeight: 700 }}>{cell.category}</span>
                        {isA06 ? (
                            <span style={{ opacity: 0.7 }}>{a06Available ? 'SCA' : '→ SCA'}</span>
                        ) : (
                            <>
                                <span aria-hidden="true">{hit ? '▣' : '▢'}</span>
                                <span>{cell.count}</span>
                            </>
                        )}
                    </button>
                );
            })}
        </div>
    );
};

export default CoverageBoard;
