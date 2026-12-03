// Empty stand-in for Node built-ins (fs, fs/promises, child_process) that some
// dependencies reference but never call in the browser build (vite.config.ts aliases them here).
const nodeBuiltinStub: Record<string, never> = {};
export default nodeBuiltinStub;
