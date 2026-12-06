import { describe, expect, it } from 'vitest';
import { DESKTOP_ENGINES } from '../../../vendor/components/studio/datahub/database/engineMeta';
import { SUPPORTED_ENGINES } from '../databaseEngines';

describe('the connection catalog on the desktop', () => {
    it('offers exactly the engines the desktop connector speaks', () => {
        expect([...DESKTOP_ENGINES].sort()).toEqual([...SUPPORTED_ENGINES].sort());
    });
});
