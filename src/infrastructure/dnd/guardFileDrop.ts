// A file dropped where nothing takes it must not replace the app: a browser's default for such a drop is to open
// the file in the window. Elements that do take files cancel the event first, and are left alone.
export function guardFileDrop(target: EventTarget = window): () => void {
    const unclaimedFile = (event: Event) => {
        const types = (event as DragEvent).dataTransfer?.types;
        return !event.defaultPrevented && !!types && Array.from(types).includes('Files');
    };
    const over = (event: Event) => {
        if (!unclaimedFile(event)) return;
        event.preventDefault();
        (event as DragEvent).dataTransfer!.dropEffect = 'none';
    };
    const drop = (event: Event) => {
        if (unclaimedFile(event)) event.preventDefault();
    };
    target.addEventListener('dragover', over);
    target.addEventListener('drop', drop);
    return () => {
        target.removeEventListener('dragover', over);
        target.removeEventListener('drop', drop);
    };
}
