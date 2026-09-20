import { describe, it, expect } from 'vitest';
import { severityRank, SEVERITY_ORDER } from '../findings';

describe('severityRank', () => {
    it('ranks critical as most severe (lowest rank)', () => {
        expect(severityRank('critical')).toBe(0);
    });

    it('ranks info as least severe (highest rank)', () => {
        expect(severityRank('info')).toBe(SEVERITY_ORDER.length - 1);
    });

    it('orders severities monotonically by risk', () => {
        const ranks = SEVERITY_ORDER.map(severityRank);
        for (let i = 1; i < ranks.length; i++) {
            expect(ranks[i]).toBeGreaterThan(ranks[i - 1]);
        }
    });
});
