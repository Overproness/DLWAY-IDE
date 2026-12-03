// Publishing to GitHub Pages from the browser, with the token already in Settings. GitHub's REST API accepts cross-origin calls from a browser
// (https://docs.github.com/en/rest/using-the-rest-api/using-cors-and-jsonp-to-make-cross-origin-requests), so no proxy is needed, and Pages can be
// switched on by the same API (https://docs.github.com/en/rest/pages/pages). The bundle goes in as one commit: a blob for each file, a tree that is exactly
// these files (so a file an earlier release had and this one does not is gone), a commit and the branch moved to it.
//
// A fine-grained token needs three permissions on the repository: Contents (write), Pages (write) and, to make the repository, Administration (write).
// A classic token needs the `repo` scope.

import type { BundleFile } from "../bundle/files";

const API = "https://api.github.com";

export type GitHubErrorCode = "token-rejected" | "not-allowed" | "exists" | "missing" | "failed";

export class GitHubPublishError extends Error {
  constructor(
    readonly code: GitHubErrorCode,
    message: string,
    readonly fix?: string,
    readonly link?: string,
    /** The status GitHub answered with, when it answered. */
    readonly status?: number,
  ) {
    super(message);
    this.name = "GitHubPublishError";
  }
}

/** What a fine-grained token needs, said once. */
export const GITHUB_PERMISSIONS = "Contents (write), Pages (write) and Administration (write)";

interface GitHubRequest {
  token: string;
  fetchFn?: typeof fetch;
}

async function call<T>(request: GitHubRequest, method: string, path: string, body?: unknown, doing = "do that"): Promise<{ status: number; data: T; headers: Headers }> {
  const fetchFn = request.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let response: Response;
  try {
    response = await fetchFn(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${request.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    throw new GitHubPublishError("failed", `Could not reach GitHub: ${error instanceof Error ? error.message : String(error)}`, "Check the connection and try again.");
  }
  if (response.ok || response.status === 204) {
    const text = await response.text();
    return { status: response.status, data: (text ? JSON.parse(text) : null) as T, headers: response.headers };
  }
  let detail = "";
  try {
    detail = String(((await response.json()) as { message?: string }).message ?? "");
  } catch {
    // An answer with no body.
  }
  if (response.status === 401) throw new GitHubPublishError("token-rejected", "GitHub did not accept the token.", "Check it in Settings → Source Control, or make a new one.", undefined, 401);
  if (response.status === 403 || response.status === 404) {
    // GitHub answers 404 to a token that may not see something, so a missing repository and a missing permission look alike.
    throw new GitHubPublishError("not-allowed", `GitHub would not let this token ${doing}${detail ? ` (${detail})` : ""}.`, `A fine-grained token needs ${GITHUB_PERMISSIONS}; a classic token needs the repo scope.`, undefined, response.status);
  }
  if (response.status === 422 && /already exists|name already/i.test(detail)) throw new GitHubPublishError("exists", "A repository with that name already exists in your account.", "Publish into it, or choose another name.", undefined, 422);
  throw new GitHubPublishError("failed", `GitHub said: ${detail || response.status}`, undefined, undefined, response.status);
}

/** Whose token this is, and what scopes a classic one has. */
export async function inspectGitHubToken(token: string, fetchFn?: typeof fetch): Promise<{ login: string; scopes: string[] | null }> {
  const { data, headers } = await call<{ login: string }>({ token, fetchFn }, "GET", "/user", undefined, "read the account");
  const scopes = headers.get("x-oauth-scopes");
  return { login: data.login, scopes: scopes === null ? null : scopes.split(",").map((s) => s.trim()).filter(Boolean) };
}

export function repoSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[^\x00-\x7f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
  return slug.length >= 2 ? slug : "dlway-model";
}

export const pagesUrl = (owner: string, repo: string): string => `https://${owner.toLowerCase()}.github.io/${repo}/`;

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export interface GitHubPublishInput {
  token: string;
  /** The account's login: the owner of the repository. */
  owner: string;
  repo: string;
  files: BundleFile[];
  message: string;
  description: string;
  /** Put the files in a repository that exists (an update), rather than making it. */
  update: boolean;
  /** Switch GitHub Pages on for the repository. True unless said otherwise: a Python app is pushed to a repository and not served by Pages. */
  pages?: boolean;
  fetchFn?: typeof fetch;
  onProgress?: (message: string) => void;
}

export interface GitHubPublished {
  repoUrl: string;
  siteUrl: string;
  commitUrl: string;
}

/** Runs `work` over `items`, a few at a time: a model's shards are each a request, and a browser holds only so many open. */
async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(work))));
  return out;
}

/** Makes (or updates) a repository holding the bundle and switches GitHub Pages on for it. */
export async function publishGitHubPages(input: GitHubPublishInput): Promise<GitHubPublished> {
  const request: GitHubRequest = { token: input.token, fetchFn: input.fetchFn };
  const { owner, repo } = input;
  const repoPath = `/repos/${owner}/${repo}`;

  let branch = "main";
  if (!input.update) {
    input.onProgress?.("Creating the repository…");
    const created = await call<{ default_branch?: string }>(request, "POST", "/user/repos", { name: repo, description: input.description.slice(0, 340), private: false, auto_init: true, has_issues: false, has_wiki: false }, "create a repository");
    branch = created.data.default_branch ?? "main";
  } else {
    const info = await call<{ default_branch?: string }>(request, "GET", repoPath, undefined, "reach the repository");
    branch = info.data.default_branch ?? "main";
  }

  input.onProgress?.(`Uploading ${input.files.length} files…`);
  const pages = input.pages !== false;
  // Pages must not pass the files through Jekyll, which would drop any whose name starts with an underscore.
  const files = pages ? [...input.files.filter((f) => f.path !== ".nojekyll"), { path: ".nojekyll", bytes: new Uint8Array(), contentType: "text/plain" }] : input.files;
  const blobs = await inBatches(files, 4, async (file) => {
    const { data } = await call<{ sha: string }>(request, "POST", `${repoPath}/git/blobs`, { content: base64(file.bytes), encoding: "base64" }, "write to the repository");
    return { path: file.path, sha: data.sha };
  });

  const head = await call<{ object: { sha: string } }>(request, "GET", `${repoPath}/git/ref/heads/${branch}`, undefined, "read the repository");
  // No base tree: the new tree is exactly these files, so what an earlier release had and this one does not is removed.
  const tree = await call<{ sha: string }>(request, "POST", `${repoPath}/git/trees`, { tree: blobs.map((b) => ({ path: b.path, mode: "100644", type: "blob", sha: b.sha })) }, "write to the repository");
  const commit = await call<{ sha: string; html_url: string }>(request, "POST", `${repoPath}/git/commits`, { message: input.message, tree: tree.data.sha, parents: [head.data.object.sha] }, "write to the repository");
  await call(request, "PATCH", `${repoPath}/git/refs/heads/${branch}`, { sha: commit.data.sha }, "write to the repository");

  if (!pages) return { repoUrl: `https://github.com/${owner}/${repo}`, siteUrl: `https://github.com/${owner}/${repo}`, commitUrl: commit.data.html_url };
  input.onProgress?.("Switching GitHub Pages on…");
  let siteUrl = pagesUrl(owner, repo);
  try {
    const pages = await call<{ html_url?: string }>(request, "POST", `${repoPath}/pages`, { source: { branch, path: "/" } }, "switch GitHub Pages on");
    siteUrl = pages.data?.html_url ?? siteUrl;
  } catch (error) {
    // Already on is what an update gets (GitHub answers 409, or 422 with a message that says so). Anything else stands.
    if (!(error instanceof GitHubPublishError) || (error.status !== 409 && error.status !== 422)) throw error;
    const existing = await call<{ html_url?: string }>(request, "GET", `${repoPath}/pages`, undefined, "read the Pages settings").catch(() => null);
    if (!existing) throw error;
    siteUrl = existing.data?.html_url ?? siteUrl;
  }
  return { repoUrl: `https://github.com/${owner}/${repo}`, siteUrl, commitUrl: commit.data.html_url };
}

/** Switches GitHub Pages off. The repository stays. */
export async function unpublishGitHubPages(input: { token: string; owner: string; repo: string; fetchFn?: typeof fetch }): Promise<void> {
  try {
    await call({ token: input.token, fetchFn: input.fetchFn }, "DELETE", `/repos/${input.owner}/${input.repo}/pages`, undefined, "switch Pages off");
  } catch (error) {
    // Already off is what was asked for. GitHub says 404 for it, which `call` reads as not allowed, so a second look decides.
    if (error instanceof GitHubPublishError && error.code === "not-allowed") {
      const still = await call({ token: input.token, fetchFn: input.fetchFn }, "GET", `/repos/${input.owner}/${input.repo}/pages`, undefined, "read the Pages settings").then(
        () => true,
        () => false,
      );
      if (!still) return;
    }
    throw error;
  }
}
