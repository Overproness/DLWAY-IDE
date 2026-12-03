// Publishing to Hugging Face from the browser: a bundle becomes a static Space in the person's own account, made and filled with their sign-in or their
// token, in requests the browser makes itself. Nothing passes through DLWAY. A static Space is free for everyone (https://huggingface.co/docs/hub/spaces-sdks-static).
//
// What a sign-in may do is `contribute-repos`: create repositories and reach the ones this app created, and nothing else in the account. It is not
// documented to delete one; `unpublish` tries, and when Hugging Face refuses it says so and points at the Space's own settings page, never asking for a wider
// scope. A Space published with a pasted token can be updated by that token, and not by a sign-in, which did not create it: the publication records which.

import type { HfAccount } from "@/lib/huggingface/token";
import type { BundleFile } from "../bundle/files";

const HUB = "https://huggingface.co";

export type HfPublishErrorCode = "token-rejected" | "not-allowed" | "exists" | "missing" | "cannot-delete" | "failed";

/** Something went wrong publishing, in words a person can act on. */
export class HfPublishError extends Error {
  constructor(
    readonly code: HfPublishErrorCode,
    message: string,
    /** What to do about it. */
    readonly fix?: string,
    /** A page that lets them do it by hand. */
    readonly link?: string,
  ) {
    super(message);
    this.name = "HfPublishError";
  }
}

/** The library's own errors carry the status code of the answer; anything else is passed through as a failure. */
function statusOf(error: unknown): number | null {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === "number" ? status : null;
}

/** An error from Hugging Face as the person should hear it. */
export function explainHubError(error: unknown, doing: string, via: "signin" | "token", noun = "Space"): HfPublishError {
  if (error instanceof HfPublishError) return error;
  const status = statusOf(error);
  const message = error instanceof Error ? error.message : String(error);
  if (status === 401) {
    return new HfPublishError("token-rejected", `Hugging Face did not accept the ${via === "signin" ? "sign-in" : "token"}.`, via === "signin" ? "It may have expired. Sign in again." : "Check it in Hugging Face's settings, or paste a new one.");
  }
  if (status === 403) {
    return new HfPublishError(
      "not-allowed",
      `Hugging Face would not let this ${via === "signin" ? "sign-in" : "token"} ${doing}.`,
      via === "signin" ? `A sign-in can only change what it created. If this ${noun} was made another way, use a token with write access.` : "The token needs write access to repositories in your account (a write token, or a fine-grained one with “Write access to contents/settings of all repos under your personal namespace”).",
    );
  }
  if (status === 404) return new HfPublishError("missing", `That ${noun} is not on Hugging Face any more.`, "Publish again to make it anew.");
  if (status === 409) return new HfPublishError("exists", `A ${noun} with that name already exists in your account.`, "Publish into it, or choose another name.");
  return new HfPublishError("failed", `Hugging Face said: ${message}`);
}

/** A name Hugging Face accepts for a repository, made from a title. */
export function spaceSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug.length >= 2 ? slug : "dlway-model";
}

/** The address a static Space is shown at: its own subdomain, with the owner and name joined by a hyphen. */
export function spaceSiteUrl(account: string, name: string): string {
  const part = (text: string) => text.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  return `https://${part(account)}-${part(name)}.hf.space`;
}

export const spacePageUrl = (account: string, name: string): string => `${HUB}/spaces/${account}/${name}`;
export const spaceSettingsUrl = (account: string, name: string): string => `${HUB}/spaces/${account}/${name}/settings`;
/** A model repository's page, and its settings. Models live at the root of the namespace; Spaces and datasets have a prefix. */
export const modelRepoUrl = (account: string, name: string): string => `${HUB}/${account}/${name}`;
export const modelRepoSettingsUrl = (account: string, name: string): string => `${HUB}/${account}/${name}/settings`;

const LICENSES: Record<string, string> = {
  mit: "mit",
  "apache-2.0": "apache-2.0",
  "bsd-3-clause": "bsd-3-clause",
  "bsd-2-clause": "bsd-2-clause",
  "gpl-3.0": "gpl-3.0",
  "cc-by-4.0": "cc-by-4.0",
  "cc-by-sa-4.0": "cc-by-sa-4.0",
  "cc-by-nc-4.0": "cc-by-nc-4.0",
  "cc0-1.0": "cc0-1.0",
  "mpl-2.0": "mpl-2.0",
};

/** The licence id Hugging Face's metadata knows, for what the person wrote; none when it is not one of the common ones (it is then left out, not guessed). */
export function hubLicense(text: string): string | undefined {
  return LICENSES[text.trim().toLowerCase()];
}

/** What kind of Space a README makes: a static one (the default), a Gradio one that runs `app_file`, or a Docker one that serves on `port`. */
export type SpaceKind = { sdk: "static" } | { sdk: "gradio"; version: string; appFile: string; pythonVersion: string } | { sdk: "docker"; port: number };

/** What a Space's README must begin with: the metadata that makes it the kind of Space it is, then the bundle's own README. */
export function spaceReadme(input: { title: string; tagline: string; license: string; readme: string; kind?: SpaceKind }): string {
  const clean = (text: string) => text.replace(/[\r\n]+/g, " ").replace(/"/g, "'").trim();
  const licence = hubLicense(input.license);
  const kind = input.kind ?? { sdk: "static" };
  const sdkLines = kind.sdk === "gradio" ? ["sdk: gradio", `sdk_version: ${kind.version}`, `app_file: ${kind.appFile}`, `python_version: "${kind.pythonVersion}"`] : kind.sdk === "docker" ? ["sdk: docker", `app_port: ${kind.port}`] : ["sdk: static"];
  const lines = [
    "---",
    `title: "${clean(input.title)}"`,
    "emoji: 🧠",
    "colorFrom: indigo",
    "colorTo: purple",
    ...sdkLines,
    "pinned: false",
    ...(licence ? [`license: ${licence}`] : []),
    ...(clean(input.tagline) ? [`short_description: "${clean(input.tagline).slice(0, 60)}"`] : []),
    "tags:",
    "  - dlway",
    kind.sdk === "static" ? "  - tensorflow-js" : "  - tensorflow",
    "---",
    "",
  ];
  return `${lines.join("\n")}${input.readme}`;
}

/** What a model repository's README must begin with: the metadata Hugging Face reads (the licence and tags), then the model card. */
export function modelRepoReadme(input: { license: string; card: string }): string {
  const licence = hubLicense(input.license);
  const lines = ["---", ...(licence ? [`license: ${licence}`] : []), "tags:", "  - dlway", "  - tensorflow-js", "---", ""];
  return lines.join("\n") + input.card;
}

/** What is known about a token, from Hugging Face. */
export interface TokenInspection {
  account: HfAccount;
  /** How it was made: a sign-in, a token with a role, or a fine-grained token. */
  kind: "signin" | "read" | "write" | "admin" | "fine-grained" | "unknown";
  /** Whether it can make and fill a Space. Null when Hugging Face's answer does not say. */
  canPublish: boolean | null;
  /** What is missing when it cannot, in words. */
  missing?: string;
  /** When a sign-in token stops working. */
  expiresAt?: number;
}

interface WhoAmIAnswer {
  name?: string;
  fullname?: string;
  avatarUrl?: string;
  auth?: {
    type?: string;
    expiresAt?: string;
    accessToken?: {
      role?: string;
      fineGrained?: { global?: string[]; scoped?: { entity?: { type?: string; name?: string }; permissions?: string[] }[] };
    };
  };
}

/** Asks Hugging Face whose token this is and what it may do. Throws `token-rejected` when Hugging Face does not accept it. */
export async function inspectHfToken(token: string, via: "signin" | "token", fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<TokenInspection> {
  const response = await fetchFn(`${HUB}/api/whoami-v2`, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401) throw explainHubError({ statusCode: 401 }, "be used", via);
  if (!response.ok) throw new HfPublishError("failed", `Hugging Face answered ${response.status} when asked whose token this is.`);
  const who = (await response.json()) as WhoAmIAnswer;
  const account: HfAccount = { name: who.name ?? "", fullName: who.fullname, avatarUrl: who.avatarUrl };
  const auth = who.auth ?? {};
  const expiresAt = auth.expiresAt ? Date.parse(auth.expiresAt) : undefined;
  if (via === "signin" || auth.type === "oauth") return { account, kind: "signin", canPublish: true, expiresAt };

  const role = auth.accessToken?.role;
  if (role === "read") return { account, kind: "read", canPublish: false, missing: "write access: this token can only read" };
  if (role === "write" || role === "admin") return { account, kind: role, canPublish: true };
  if (role === "fineGrained") {
    const fine = auth.accessToken?.fineGrained;
    const allowed = (fine?.global ?? []).includes("repo.write") || (fine?.scoped ?? []).some((s) => s.entity?.type === "user" && s.entity.name === account.name && (s.permissions ?? []).includes("repo.write"));
    return allowed ? { account, kind: "fine-grained", canPublish: true } : { account, kind: "fine-grained", canPublish: false, missing: `write access to the repositories in your account (“Write access to contents/settings of all repos under your personal namespace”, repo.write)` };
  }
  return { account, kind: "unknown", canPublish: null };
}

export interface PublishInput {
  /** Every file of the bundle. */
  files: BundleFile[];
  accessToken: string;
  /** The account the Space is made under: the namespace of the connection. */
  account: string;
  /** The Space's name: a slug. */
  name: string;
  title: string;
  tagline: string;
  license: string;
  via: "signin" | "token";
  /** Fill a Space that exists (an update), rather than make one. */
  update: boolean;
  onProgress?: (message: string) => void;
}

export interface Published {
  /** The Space's page on huggingface.co. */
  pageUrl: string;
  /** The address the model's page is served at. */
  siteUrl: string;
  commitUrl?: string;
}

/** The slice of the hub library this file uses, so a test can stand one in. */
export type Hub = Pick<typeof import("@huggingface/hub"), "createRepo" | "commit" | "listFiles" | "deleteRepo">;

const loadHub = (): Promise<Hub> => import("@huggingface/hub");

/** Makes (or updates) a Space of the kind given. A static one is the web app; a Gradio or Docker one runs a Python target. */
async function publishSpace(input: PublishInput, kind: SpaceKind, hub?: Hub): Promise<Published> {
  const lib = hub ?? (await loadHub());
  const repo = { type: "space" as const, name: `${input.account}/${input.name}` };
  try {
    if (!input.update) {
      input.onProgress?.("Creating the Space…");
      await lib.createRepo({ repo, accessToken: input.accessToken, sdk: kind.sdk, visibility: "public" });
    }

    const readmeFile = input.files.find((f) => f.path === "README.md");
    const readme = spaceReadme({ title: input.title, tagline: input.tagline, license: input.license, readme: readmeFile ? new TextDecoder().decode(readmeFile.bytes) : "", kind });
    const files = [...input.files.filter((f) => f.path !== "README.md"), { path: "README.md", bytes: new TextEncoder().encode(readme), contentType: "text/markdown" }];

    const operations: Parameters<Hub["commit"]>[0]["operations"] = files.map((f) => ({ operation: "addOrUpdate" as const, path: f.path, content: new Blob([f.bytes as BlobPart], { type: f.contentType }) }));
    if (input.update) {
      // Files an earlier release had and this one does not (an older model's shards) are removed, so the Space holds exactly this release.
      input.onProgress?.("Looking at what the Space holds…");
      const keep = new Set(files.map((f) => f.path));
      for await (const entry of lib.listFiles({ repo, accessToken: input.accessToken, recursive: true })) {
        if (entry.type === "file" && !keep.has(entry.path) && entry.path !== ".gitattributes") operations.push({ operation: "delete" as const, path: entry.path });
      }
    }

    input.onProgress?.(`Uploading ${files.length} files…`);
    const committed = await lib.commit({
      repo,
      accessToken: input.accessToken,
      title: input.update ? "Update the model from DLWAY" : "Add the model from DLWAY",
      operations,
      // The basic upload, not the Xet protocol: the files are a few megabytes each, and it needs no WebAssembly in the page.
      useXet: false,
    });
    return { pageUrl: spacePageUrl(input.account, input.name), siteUrl: spaceSiteUrl(input.account, input.name), commitUrl: committed?.commit?.url };
  } catch (error) {
    const explained = explainHubError(error, input.update ? "update this Space" : "create a Space", input.via);
    // Gradio and Docker Spaces run on compute, which Hugging Face sells: a refusal to create one is most likely the plan, and the screen has said so first.
    const status = statusOf(error);
    if (kind.sdk !== "static" && !input.update && (status === 402 || status === 403)) {
      throw new HfPublishError("not-allowed", `Hugging Face would not let this ${input.via === "signin" ? "sign-in" : "token"} create a ${kind.sdk === "gradio" ? "Gradio" : "Docker"} Space.`, "These Spaces run on compute and need a paid Hugging Face plan (PRO, or Team or Enterprise for an organisation). A static Space is free.");
    }
    throw explained;
  }
}

/** Makes (or updates) a static Space holding the bundle. */
export const publishStaticSpace = (input: PublishInput, hub?: Hub): Promise<Published> => publishSpace(input, { sdk: "static" }, hub);

/** Makes (or updates) a Gradio or Docker Space that runs a Python target. */
export const publishPythonSpace = (input: PublishInput & { kind: Exclude<SpaceKind, { sdk: "static" }> }, hub?: Hub): Promise<Published> => publishSpace(input, input.kind, hub);

/** Deletes a repository of ours. A sign-in may not be allowed to; the error then links to its settings page, where the person can. */
async function deleteHubRepo(kind: "space" | "model", input: { account: string; name: string; accessToken: string; via: "signin" | "token" }, hub?: Hub): Promise<void> {
  const lib = hub ?? (await loadHub());
  const noun = kind === "space" ? "Space" : "model repository";
  try {
    await lib.deleteRepo({ repo: { type: kind, name: `${input.account}/${input.name}` }, accessToken: input.accessToken });
  } catch (error) {
    const status = statusOf(error);
    if (status === 403) {
      throw new HfPublishError("cannot-delete", `Hugging Face would not let this ${input.via === "signin" ? "sign-in" : "token"} delete the ${noun}.`, "Delete it on its settings page on Hugging Face. DLWAY does not ask for a wider permission to do it.", kind === "space" ? spaceSettingsUrl(input.account, input.name) : modelRepoSettingsUrl(input.account, input.name));
    }
    if (status === 404) return; // already gone: what was asked for has happened
    throw explainHubError(error, `delete the ${noun}`, input.via, noun);
  }
}

/** Deletes a Space. */
export const deleteStaticSpace = (input: { account: string; name: string; accessToken: string; via: "signin" | "token" }, hub?: Hub): Promise<void> => deleteHubRepo("space", input, hub);

/** Deletes a model repository. */
export const deleteModelRepo = (input: { account: string; name: string; accessToken: string; via: "signin" | "token" }, hub?: Hub): Promise<void> => deleteHubRepo("model", input, hub);

export interface ModelRepoInput {
  /** The model-files target's files: dlway.json, model/, MODEL_CARD.md and a README on loading them. */
  files: BundleFile[];
  accessToken: string;
  account: string;
  name: string;
  license: string;
  via: "signin" | "token";
  /** Fill a repository that exists (an update), rather than make one. */
  update: boolean;
  onProgress?: (message: string) => void;
}

/** Makes (or updates) a model repository holding the model's files and its card. It publishes the model, not an app. */
export async function publishModelRepo(input: ModelRepoInput, hub?: Hub): Promise<{ pageUrl: string; commitUrl?: string }> {
  const lib = hub ?? (await loadHub());
  const repo = { type: "model" as const, name: `${input.account}/${input.name}` };
  try {
    if (!input.update) {
      input.onProgress?.("Creating the repository…");
      await lib.createRepo({ repo, accessToken: input.accessToken, visibility: "public" });
    }
    // The model card becomes the repository's README, which is what Hugging Face shows; the note on loading the files is kept beside it.
    const card = input.files.find((f) => f.path === "MODEL_CARD.md");
    const usage = input.files.find((f) => f.path === "README.md");
    const readme = modelRepoReadme({ license: input.license, card: card ? new TextDecoder().decode(card.bytes) : "" });
    const files: BundleFile[] = [
      ...input.files.filter((f) => f.path !== "MODEL_CARD.md" && f.path !== "README.md"),
      { path: "README.md", bytes: new TextEncoder().encode(readme), contentType: "text/markdown" },
      ...(usage ? [{ path: "USAGE.md", bytes: usage.bytes, contentType: "text/markdown" }] : []),
    ];
    const operations: Parameters<Hub["commit"]>[0]["operations"] = files.map((f) => ({ operation: "addOrUpdate" as const, path: f.path, content: new Blob([f.bytes as BlobPart], { type: f.contentType }) }));
    if (input.update) {
      input.onProgress?.("Looking at what the repository holds…");
      const keep = new Set(files.map((f) => f.path));
      for await (const entry of lib.listFiles({ repo, accessToken: input.accessToken, recursive: true })) {
        if (entry.type === "file" && !keep.has(entry.path) && entry.path !== ".gitattributes") operations.push({ operation: "delete" as const, path: entry.path });
      }
    }
    input.onProgress?.(`Uploading ${files.length} files…`);
    const committed = await lib.commit({ repo, accessToken: input.accessToken, title: input.update ? "Update the model from DLWAY" : "Add the model from DLWAY", operations, useXet: false });
    return { pageUrl: modelRepoUrl(input.account, input.name), commitUrl: committed?.commit?.url };
  } catch (error) {
    throw explainHubError(error, input.update ? "update this repository" : "create a repository", input.via, "model repository");
  }
}

