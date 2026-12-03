// The libraries a code step can load before its script runs.
//
//   JavaScript   "name@1.2.3"   an npm package at ONE exact version, loaded as an ES module from the jsDelivr CDN and handed to
//                               the script through require("name") (its default export when it has one, otherwise the module).
//   Python       "numpy"        a package Pyodide ships with, loaded by name.
//                "name==1.2.3"  a pure-Python package from PyPI at one exact version, installed with micropip.
//
// Versions are exact on purpose: what a step runs is what was reviewed and trusted, and the package list is part of the trust
// hash, so changing a name or a version asks for the code to be trusted again. The packages' own code runs in the step's worker
// with the same powers as the script — a worker is not a security boundary — and comes from a CDN, so a step that uses them needs
// network access the first time.

import type { CodeRuntime } from "../ml/codeRun";

export const NPM_SPEC = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
export const PIP_SPEC = /^[A-Za-z0-9][A-Za-z0-9_.-]*==[A-Za-z0-9][A-Za-z0-9_.+!-]*$/;
export const PYODIDE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export type PackageKind = "npm" | "pip" | "pyodide";

/** What a package entry is for this runtime, or null when it is not a valid entry for it. */
export function classifyPackage(runtime: CodeRuntime, spec: string): PackageKind | null {
  if (runtime === "javascript") return NPM_SPEC.test(spec) ? "npm" : null;
  if (PIP_SPEC.test(spec)) return "pip";
  return PYODIDE_NAME.test(spec) ? "pyodide" : null;
}

/** The name a script requires an npm package by: the spec without its version. */
export function npmModuleName(spec: string): string {
  return spec.slice(0, spec.lastIndexOf("@"));
}

/** What is wrong with these entries for this runtime, in words a person can act on (empty when they are fine). */
export function packageProblems(runtime: CodeRuntime, packages: string[] | undefined): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const spec of packages ?? []) {
    if (classifyPackage(runtime, spec) === null) {
      problems.push(
        runtime === "javascript"
          ? `"${spec}" isn't an exact npm version, write it as name@1.2.3 (for example lodash@4.17.21).`
          : `"${spec}" isn't a package name (numpy) or an exact PyPI version (tabulate==0.9.0).`,
      );
      continue;
    }
    const key = runtime === "javascript" ? npmModuleName(spec) : spec.split("==")[0].toLowerCase();
    if (seen.has(key)) problems.push(`"${key}" is listed more than once.`);
    seen.add(key);
  }
  return problems;
}
