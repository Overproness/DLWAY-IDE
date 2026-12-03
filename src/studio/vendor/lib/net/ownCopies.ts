// Libraries this site serves itself instead of loading them from a CDN (trust_and_gpu_plan.md, W3). scripts/runtime-assets.mjs puts each
// pinned file under /runtime-assets/<host>/<path>, and next.config.ts hands the browser the list of CDN addresses it now answers for
// (NEXT_PUBLIC_OWN_COPY_BASES), only when every file is in place. An address under one of those bases is rewritten to the copy here; any
// other address (a package someone adds to a code step, a Python wheel) is left alone and still goes to its CDN.

export const OWN_COPY_ROOT = "/runtime-assets";

/** The bases from the build, or none. A malformed value means none: the CDN addresses keep working. */
export function parseOwnCopyBases(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((b): b is string => typeof b === "string" && /^https:\/\/[^/]+\/.+\/$/.test(b)) : [];
  } catch {
    return [];
  }
}

const BUILD_BASES = parseOwnCopyBases(process.env.NEXT_PUBLIC_OWN_COPY_BASES);

/** This site's address for a CDN address it has its own copy of, or null. A folder address (with or without its trailing slash) counts
 *  when it is one of the bases or inside one, so a library told "load your parts from this folder" gets the folder here. */
export function ownCopyPath(url: string, bases: readonly string[] = BUILD_BASES): string | null {
  if (bases.length === 0) return null;
  if (!bases.some((base) => url.startsWith(base) || `${url}/` === base)) return null;
  try {
    const source = new URL(url);
    return `${OWN_COPY_ROOT}/${source.hostname}${source.pathname}${source.search}`;
  } catch {
    return null;
  }
}

export const ownCopiesActive = (bases: readonly string[] = BUILD_BASES): boolean => bases.length > 0;
