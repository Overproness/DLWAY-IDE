import { describe, expect, it } from 'vitest';
import { lookupName, requirementsText } from '../requirements';

describe('Python package helpers', () => {
    it('looks up plain names only', () => {
        expect(lookupName(' pandas ')).toBe('pandas');
        expect(lookupName('scikit-learn')).toBe('scikit-learn');
        expect(lookupName('numpy>=1.26')).toBeNull();
        expect(lookupName('pandas numpy')).toBeNull();
        expect(lookupName('')).toBeNull();
    });

    it('writes pinned requirements without the packaging tools, sorted by name', () => {
        const text = requirementsText([
            { name: 'pip', version: '24.0' },
            { name: 'Pandas', version: '2.2.0' },
            { name: 'numpy', version: '1.26.4' },
            { name: 'setuptools', version: '69.0' },
        ]);
        expect(text).toBe('numpy==1.26.4\nPandas==2.2.0\n');
        expect(requirementsText([])).toBe('');
    });
});
