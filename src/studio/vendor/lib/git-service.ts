// Real git, fully in the browser, via isomorphic-git.
//
// The repository lives in an IndexedDB-backed filesystem (lightning-fs), one
// repo per project name, so history survives page reloads. Before every
// operation the current editor workspace is mirrored into that filesystem;
// after history-changing operations (checkout, pull, discard) the resulting
// files are pushed back into the editor through the workspace store.
//
// Push/pull talk to real remotes (e.g. GitHub) over HTTP. Browsers cannot
// speak git's smart-HTTP protocol cross-origin without CORS headers, so a
// CORS proxy is used (configurable in the Account view; defaults to
// isomorphic-git's public proxy).

import git from "isomorphic-git";
import http from "isomorphic-git/http/web";
import LightningFS from "@isomorphic-git/lightning-fs";
import { getWorkspace } from "@/lib/workspace-store";
import { getGitHubCredentials, getProfile } from "@/lib/account-store";
import { relayForRemote } from "@/lib/git-relay";

// Lazily construct the IndexedDB-backed filesystem. LightningFS calls
// indexedDB.open(...) in its constructor, so it must never be instantiated
// during SSR (where `indexedDB` doesn't exist). Every exported function below
// calls getLfs()/getPfs() instead of referencing module-level instances.
let _lfs: LightningFS | null = null;
let _pfs: LightningFS["promises"] | null = null;

function getLfs(): LightningFS {
  if (!_lfs) {
    _lfs = new LightningFS("dlway-git");
  }
  return _lfs;
}

function getPfs(): LightningFS["promises"] {
  if (!_pfs) {
    _pfs = getLfs().promises;
  }
  return _pfs;
}

export type GitStatusCode = "M" | "A" | "D" | "U";

export interface GitFileStatus {
  path: string;
  status: GitStatusCode;
  staged: boolean;
  /** also has unstaged modifications on top of the staged ones */
  partiallyStaged?: boolean;
}

export interface GitCommitInfo {
  oid: string;
  message: string;
  author: string;
  email: string;
  timestamp: number; // ms
}

export interface GitBranchInfo {
  current: string;
  local: string[];
  remote: string[];
}

function repoDir(): string {
  const name = getWorkspace().projectName || "my-project";
  return `/repos/${name.replace(/[^a-zA-Z0-9-_]/g, "_")}`;
}

function gitAuthor() {
  const creds = getGitHubCredentials();
  const profile = getProfile();
  return {
    name: creds.authorName || profile.name || "DLWAY User",
    email: creds.authorEmail || profile.email || "user@dlway.local",
  };
}

function onAuth() {
  const creds = getGitHubCredentials();
  return { username: creds.username || creds.token, password: creds.token };
}

// ── FS helpers ───────────────────────────────────────────────────────────────
async function mkdirp(path: string) {
  const pfs = getPfs();
  const parts = path.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += `/${p}`;
    try { await pfs.mkdir(cur); } catch { /* exists */ }
  }
}

async function listFilesRecursive(dir: string, base = ""): Promise<string[]> {
  const pfs = getPfs();
  const out: string[] = [];
  let entries: string[] = [];
  try { entries = await pfs.readdir(dir); } catch { return out; }
  for (const entry of entries) {
    if (entry === ".git") continue;
    const full = `${dir}/${entry}`;
    const rel = base ? `${base}/${entry}` : entry;
    const stat = await pfs.stat(full);
    if (stat.type === "dir") {
      out.push(...await listFilesRecursive(full, rel));
    } else {
      out.push(rel);
    }
  }
  return out;
}

/** Mirror the editor workspace into the git working directory. */
export async function syncWorkspaceToRepo(): Promise<void> {
  const pfs = getPfs();
  const dir = repoDir();
  await mkdirp(dir);
  const files = getWorkspace().files;

  // Write/update all workspace files
  for (const [path, content] of Object.entries(files)) {
    const full = `${dir}/${path}`;
    const parent = full.substring(0, full.lastIndexOf("/"));
    if (parent !== dir) await mkdirp(parent);
    let existing: string | null = null;
    try { existing = await pfs.readFile(full, "utf8") as string; } catch { /* new file */ }
    if (existing !== content) await pfs.writeFile(full, content, "utf8");
  }

  // Remove repo files that no longer exist in the workspace
  const repoFiles = await listFilesRecursive(dir);
  for (const rel of repoFiles) {
    if (files[rel] === undefined) {
      try { await pfs.unlink(`${dir}/${rel}`); } catch { /* already gone */ }
    }
  }
}

/** Read every tracked/working file out of the repo (after checkout/pull). */
export async function readRepoFiles(): Promise<Record<string, string>> {
  const pfs = getPfs();
  const dir = repoDir();
  const out: Record<string, string> = {};
  for (const rel of await listFilesRecursive(dir)) {
    try { out[rel] = await pfs.readFile(`${dir}/${rel}`, "utf8") as string; } catch { /* binary */ }
  }
  return out;
}

// ── Repo lifecycle ───────────────────────────────────────────────────────────
export async function repoExists(): Promise<boolean> {
  const pfs = getPfs();
  try {
    await pfs.stat(`${repoDir()}/.git`);
    return true;
  } catch { return false; }
}

export async function initRepo(): Promise<void> {
  const lfs = getLfs();
  const dir = repoDir();
  await mkdirp(dir);
  await git.init({ fs: lfs, dir, defaultBranch: "main" });
  await syncWorkspaceToRepo();
}

export async function cloneRepo(url: string, onProgress?: (phase: string) => void): Promise<Record<string, string>> {
  const lfs = getLfs();
  const pfs = getPfs();
  const creds = getGitHubCredentials();
  // Asked before anything is touched: a relay the person has not agreed to stops the clone here (lib/git-relay.ts).
  const relay = relayForRemote(creds.corsProxy);
  const dir = repoDir();
  // Clone into a clean directory
  try { await pfs.stat(dir); await wipeRepo(); } catch { /* didn't exist */ }
  await mkdirp(dir);
  await git.clone({
    fs: lfs, http, dir, url,
    corsProxy: relay,
    singleBranch: false,
    depth: 50,
    onAuth,
    onProgress: e => onProgress?.(`${e.phase} ${e.loaded ?? ""}${e.total ? `/${e.total}` : ""}`),
  });
  return readRepoFiles();
}

export async function wipeRepo(): Promise<void> {
  const pfs = getPfs();
  const dir = repoDir();
  async function rmrf(path: string) {
    let stat;
    try { stat = await pfs.stat(path); } catch { return; }
    if (stat.type === "dir") {
      for (const entry of await pfs.readdir(path)) await rmrf(`${path}/${entry}`);
      try { await pfs.rmdir(path); } catch { /* ignore */ }
    } else {
      try { await pfs.unlink(path); } catch { /* ignore */ }
    }
  }
  await rmrf(dir);
}

// ── Status ───────────────────────────────────────────────────────────────────
export async function getStatuses(): Promise<GitFileStatus[]> {
  const lfs = getLfs();
  const dir = repoDir();
  await syncWorkspaceToRepo();
  const matrix = await git.statusMatrix({ fs: lfs, dir });
  const result: GitFileStatus[] = [];

  for (const [path, head, workdir, stage] of matrix) {
    if (head === 1 && workdir === 1 && stage === 1) continue; // unmodified

    if (head === 0) {
      // New file
      if (stage === 0) result.push({ path, status: "U", staged: false });
      else result.push({ path, status: "A", staged: true, partiallyStaged: stage === 3 });
    } else if (workdir === 0) {
      // Deleted
      result.push({ path, status: "D", staged: stage === 0 });
    } else {
      // Modified
      if (stage === 1) result.push({ path, status: "M", staged: false });
      else result.push({ path, status: "M", staged: true, partiallyStaged: stage === 3 });
    }
  }
  return result;
}

export async function stagePath(path: string): Promise<void> {
  const lfs = getLfs();
  const pfs = getPfs();
  const dir = repoDir();
  // Deleted files must be staged with git.remove
  try {
    await pfs.stat(`${dir}/${path}`);
    await git.add({ fs: lfs, dir, filepath: path });
  } catch {
    await git.remove({ fs: lfs, dir, filepath: path });
  }
}

export async function unstagePath(path: string): Promise<void> {
  const lfs = getLfs();
  await git.resetIndex({ fs: lfs, dir: repoDir(), filepath: path });
}

// ── Commit / log ─────────────────────────────────────────────────────────────
export async function commitStaged(message: string): Promise<string> {
  const lfs = getLfs();
  return git.commit({ fs: lfs, dir: repoDir(), message, author: gitAuthor() });
}

export async function getLog(depth = 30): Promise<GitCommitInfo[]> {
  const lfs = getLfs();
  try {
    const entries = await git.log({ fs: lfs, dir: repoDir(), depth });
    return entries.map(e => ({
      oid: e.oid,
      message: e.commit.message.trim(),
      author: e.commit.author.name,
      email: e.commit.author.email,
      timestamp: e.commit.author.timestamp * 1000,
    }));
  } catch {
    return []; // no commits yet
  }
}

/** Content of a file at HEAD (null if it doesn't exist there). */
export async function getHeadContent(path: string): Promise<string | null> {
  const lfs = getLfs();
  try {
    const dir = repoDir();
    const oid = await git.resolveRef({ fs: lfs, dir, ref: "HEAD" });
    const { blob } = await git.readBlob({ fs: lfs, dir, oid, filepath: path });
    return new TextDecoder().decode(blob);
  } catch {
    return null;
  }
}

// ── Branches ─────────────────────────────────────────────────────────────────
export async function getBranches(): Promise<GitBranchInfo> {
  const lfs = getLfs();
  const dir = repoDir();
  const local = await git.listBranches({ fs: lfs, dir });
  let remote: string[] = [];
  try {
    remote = (await git.listBranches({ fs: lfs, dir, remote: "origin" }))
      .filter(b => b !== "HEAD")
      .map(b => `origin/${b}`);
  } catch { /* no remote */ }
  const current = (await git.currentBranch({ fs: lfs, dir, fullname: false })) || "main";
  return { current, local, remote };
}

export async function createAndCheckoutBranch(name: string): Promise<void> {
  const lfs = getLfs();
  const dir = repoDir();
  await git.branch({ fs: lfs, dir, ref: name, checkout: true });
}

/** Checkout an existing branch; returns the resulting working-tree files. */
export async function checkoutBranch(name: string): Promise<Record<string, string>> {
  const lfs = getLfs();
  const dir = repoDir();
  await git.checkout({ fs: lfs, dir, ref: name, force: true });
  return readRepoFiles();
}

/** Restore a single file to its HEAD content (discard changes). */
export async function discardChanges(path: string): Promise<string | null> {
  const lfs = getLfs();
  const pfs = getPfs();
  const dir = repoDir();
  try {
    await git.checkout({ fs: lfs, dir, filepaths: [path], force: true });
    return await pfs.readFile(`${dir}/${path}`, "utf8") as string;
  } catch {
    return null;
  }
}

// ── Remote sync ──────────────────────────────────────────────────────────────
export async function ensureRemote(): Promise<string> {
  const lfs = getLfs();
  const creds = getGitHubCredentials();
  if (!creds.remoteUrl) throw new Error("No remote URL configured, set it in the Account view.");
  const dir = repoDir();
  try {
    await git.addRemote({ fs: lfs, dir, remote: "origin", url: creds.remoteUrl, force: true });
  } catch { /* exists with same url */ }
  return creds.remoteUrl;
}

export async function pushToRemote(): Promise<string> {
  const lfs = getLfs();
  const creds = getGitHubCredentials();
  if (!creds.token) throw new Error("No GitHub token configured, add one in the Account view.");
  const relay = relayForRemote(creds.corsProxy);
  await ensureRemote();
  const dir = repoDir();
  const branch = (await git.currentBranch({ fs: lfs, dir, fullname: false })) || "main";
  const res = await git.push({
    fs: lfs, http, dir,
    remote: "origin",
    ref: branch,
    corsProxy: relay,
    onAuth,
  });
  if (res.error) throw new Error(String(res.error));
  return branch;
}

export async function pullFromRemote(): Promise<Record<string, string>> {
  const lfs = getLfs();
  const creds = getGitHubCredentials();
  const relay = relayForRemote(creds.corsProxy);
  await ensureRemote();
  const dir = repoDir();
  const branch = (await git.currentBranch({ fs: lfs, dir, fullname: false })) || "main";
  await git.pull({
    fs: lfs, http, dir,
    ref: branch,
    singleBranch: true,
    corsProxy: relay,
    author: gitAuthor(),
    onAuth,
  });
  return readRepoFiles();
}