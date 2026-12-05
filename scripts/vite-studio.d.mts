import type { Plugin } from 'vite';

export declare function studioResolver(): Plugin;
export declare function oneIdPerFile(): Plugin | null;
export declare function studioDefines(): Record<string, string>;
