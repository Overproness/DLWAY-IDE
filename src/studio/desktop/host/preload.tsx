// A lazily loaded view that can also be loaded ahead of time. `React.lazy` suspends on its first render even
// when the code is already in memory, and React then keeps the "Loading…" placeholder up for about 300 ms;
// a view that was preloaded renders straight away instead.
import React, { lazy, useState, type ComponentType } from 'react';

export interface Preloadable<P> {
    (props: P): React.ReactElement;
    preload(): Promise<unknown>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function preloadable<C extends ComponentType<any>>(load: () => Promise<C>): Preloadable<React.ComponentProps<C>> {
    let loaded: C | null = null;
    let pending: Promise<C> | null = null;
    const preload = () =>
        (pending ??= load().then(
            (component) => (loaded = component),
            (error) => {
                pending = null; // a failed load is tried again on the next use
                throw error;
            },
        ));
    const Deferred = lazy(() => preload().then((component) => ({ default: component })));

    const View = ((props: React.ComponentProps<C>) => {
        // Chosen once per mount: swapping the component type later would remount the view and lose its state.
        const [Component] = useState<ComponentType<React.ComponentProps<C>>>(() => loaded ?? (Deferred as unknown as ComponentType<React.ComponentProps<C>>));
        return <Component {...props} />;
    }) as Preloadable<React.ComponentProps<C>>;
    View.preload = preload;
    return View;
}

const idle = () =>
    new Promise<void>((resolve) => {
        // Not requestIdleCallback: a hidden frame may never be considered idle.
        setTimeout(resolve, 50);
    });

/** Loads the views one at a time, leaving room for the page to respond in between. Failures are left to the view itself. */
export async function preloadAll(views: Array<Preloadable<never>>, cancelled: () => boolean = () => false): Promise<void> {
    for (const view of views) {
        await idle();
        if (cancelled()) return;
        await view.preload().catch((error) => console.warn('[studio] could not preload a view', error));
    }
}
