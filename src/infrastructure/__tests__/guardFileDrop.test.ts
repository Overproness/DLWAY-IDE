import { describe, expect, it } from 'vitest';
import { guardFileDrop } from '../dnd/guardFileDrop';

function drag(type: 'dragover' | 'drop', types: string[]) {
    const event = new Event(type, { cancelable: true });
    const dataTransfer = { types, dropEffect: 'copy' };
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    return { event, dataTransfer };
}

describe('guardFileDrop', () => {
    it('refuses a file nothing else claimed', () => {
        const target = new EventTarget();
        guardFileDrop(target);
        const over = drag('dragover', ['Files']);
        target.dispatchEvent(over.event);
        expect(over.event.defaultPrevented).toBe(true);
        expect(over.dataTransfer.dropEffect).toBe('none');
        const drop = drag('drop', ['Files']);
        target.dispatchEvent(drop.event);
        expect(drop.event.defaultPrevented).toBe(true);
    });

    it('leaves a drop target that already took the event, and drags that carry no file', () => {
        const target = new EventTarget();
        target.addEventListener('dragover', (e) => e.preventDefault()); // an element that accepts files
        guardFileDrop(target);
        const claimed = drag('dragover', ['Files']);
        target.dispatchEvent(claimed.event);
        expect(claimed.dataTransfer.dropEffect).toBe('copy');
        const text = drag('drop', ['text/plain']);
        target.dispatchEvent(text.event);
        expect(text.event.defaultPrevented).toBe(false);
    });

    it('can be removed', () => {
        const target = new EventTarget();
        guardFileDrop(target)();
        const drop = drag('drop', ['Files']);
        target.dispatchEvent(drop.event);
        expect(drop.event.defaultPrevented).toBe(false);
    });
});
