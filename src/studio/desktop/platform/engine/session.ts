// Which native engine session an engine handle is, for work Rust does in one call (lib/dataHub/engine/profile.ts).
// No imports, so the handle wrappers and their tests can use it.

/** The native session behind an engine handle, for work done in Rust in one call (lib/dataHub/engine/profile.ts). */
export const NATIVE_SESSION = Symbol.for('dlway.engine.nativeSession');

export function nativeSessionOf(engine: unknown): number | null {
    const value = (engine as Record<symbol, unknown> | null)?.[NATIVE_SESSION];
    const session = typeof value === 'function' ? (value as () => unknown)() : value;
    return typeof session === 'number' ? session : null;
}
