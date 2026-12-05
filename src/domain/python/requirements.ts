// Package names and requirements.txt text for the Python view (application/python/packages.ts).

export interface InstalledPackage {
    name: string;
    version: string;
}

/** A single plain package name (no version, extras or URL): only those are looked up on PyPI. */
export const lookupName = (spec: string): string | null => {
    const name = spec.trim();
    return /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(name) ? name : null;
};

/** Packaging tools pip itself leaves out of `pip freeze`. */
const TOOLS = new Set(['pip', 'setuptools', 'wheel', 'distribute']);

/** `name==version` lines, sorted by name, without the packaging tools. */
export function requirementsText(packages: InstalledPackage[]): string {
    const lines = packages
        .filter((p) => !TOOLS.has(p.name.toLowerCase()))
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
        .map((p) => `${p.name}==${p.version}`);
    return lines.length ? `${lines.join('\n')}\n` : '';
}
