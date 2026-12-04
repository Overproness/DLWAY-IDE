import { describe, expect, it } from 'vitest';
import { ignoreNativeDropHandles } from '..';

describe('ignoreNativeDropHandles', () => {
    it('removes the engine call that shows a dialog for protected folders, and keeps the rest', () => {
        class Item {}
        Object.assign(Item.prototype, { getAsFileSystemHandle: async () => null, webkitGetAsEntry: () => null });
        ignoreNativeDropHandles(Item.prototype);
        const item = new Item() as unknown as { getAsFileSystemHandle?: unknown; webkitGetAsEntry?: unknown };
        expect(item.getAsFileSystemHandle).toBeUndefined();
        expect(item.webkitGetAsEntry).toBeTypeOf('function');
    });

    it('does nothing where there is no such object', () => {
        expect(() => ignoreNativeDropHandles(undefined)).not.toThrow();
    });
});
