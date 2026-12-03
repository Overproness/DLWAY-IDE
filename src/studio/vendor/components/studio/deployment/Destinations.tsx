"use client";

// Where a build goes: a Hugging Face static Space, GitHub Pages, the project folder, and the link, QR code and embed code once it is live. DLWAY hosts nothing: each
// of these is the person's own account or their own disk, reached by requests the browser makes itself, and a site stays up until they take it down.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { encodeQr, qrSvg } from "@/lib/deploy/share/qr";
import { cn } from "@/lib/utils";
import { getWorkspace, subscribeWorkspace } from "@/lib/workspace-store";
import { requestOpenView } from "@/lib/studioNavigation";
import { useHfConnection } from "@/lib/huggingface/useHfConnection";
import { gitHubConnection } from "@/lib/deploy/publish/run";
import { GITHUB_PERMISSIONS, repoSlug } from "@/lib/deploy/publish/github";
import { modelRepoUrl, spaceSlug } from "@/lib/deploy/publish/huggingface";
import { folderNameOf } from "@/lib/deploy/publish/projectFolder";
import type { Publication } from "@/lib/deploy/records";
import { isHubBundle } from "@/lib/deploy/hub/bundle";
import { hubIframeSnippet } from "@/lib/deploy/hub/targets";
import { iframeSnippet, widgetSnippet } from "@/lib/deploy/targets";
import { pythonSupport } from "@/lib/deploy/targets/python";
import { downloadBlob } from "@/lib/download";
import { Callout, HubButton, Tag, TypeBadge } from "../datahub/ui/hub";
import { HuggingFaceConnect } from "../huggingface/HuggingFaceConnect";
import { Card, CodeBlock, CopyButton, SectionHeader, TextInput } from "../research/kit";
import { Caption, when } from "./ui";
import { renderSocialCard } from "./socialCard";
import type { DeploymentController } from "./useDeployment";

type Destination = Publication["destination"];

function Result({ controller, destination }: { controller: DeploymentController; destination: Destination }) {
  const note = controller.publishNote;
  if (!note || note.destination !== destination) return null;
  if (note.kind === "ok") return <Callout tone="success">{note.message}</Callout>;
  return (
    <Callout
      tone="danger"
      actions={
        note.link ? (
          <a href={note.link} target="_blank" rel="noopener noreferrer" className="text-[12px] font-semibold text-primary underline-offset-2 hover:underline">
            Open it ↗
          </a>
        ) : undefined
      }
    >
      <span className="font-semibold">{note.message}</span> {note.fix}
    </Callout>
  );
}

function Frame({ badge, title, tag, description, children }: { badge: string; title: string; tag?: ReactNode; description: ReactNode; children: ReactNode }) {
  return (
    <Card className="flex gap-3.5 p-4">
      <TypeBadge label={badge} size={32} tone="neutral" className="mt-0.5" />
      <div role="group" aria-label={title} className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-display text-[14.5px] font-semibold tracking-tight text-foreground">{title}</h3>
          {tag}
        </div>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">{description}</p>
        {children}
      </div>
    </Card>
  );
}

function LiveLine({ publication }: { publication: Publication }) {
  // A Space's own page on Hugging Face is where it is managed; the address a visitor opens (and the one to share and embed) is the site.
  const onHub = publication.destination === "huggingface-space" ? `https://huggingface.co/spaces/${publication.target}` : publication.destination === "github-pages" ? `https://github.com/${publication.target}` : null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-[12.5px]">
      <a href={publication.url} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-[12px] text-primary underline-offset-2 hover:underline">
        {publication.url} ↗
      </a>
      <span className="text-muted-foreground">
        published {when(publication.publishedAt)} · {publication.connection === "signin" ? "with a sign-in" : "with a token"}
      </span>
      {onHub && (
        <a href={onHub} target="_blank" rel="noopener noreferrer" className="text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
          {publication.destination === "huggingface-space" ? "Space page ↗" : "Repository ↗"}
        </a>
      )}
    </p>
  );
}

function NameField({ id, label, value, onChange, hint }: { id: string; label: string; value: string; onChange: (value: string) => void; hint: string }) {
  return (
    <div className="flex max-w-[360px] flex-col gap-1">
      <label htmlFor={id} className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">
        {label}
      </label>
      <TextInput id={id} value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="text-[11px] text-muted-foreground">{hint}</span>
    </div>
  );
}

export function HuggingFaceDestination({ controller }: { controller: DeploymentController }) {
  const { working, publishing, build } = controller;
  const connection = useHfConnection();
  const publication = working?.deployment.publications["huggingface-space"];
  const slug = spaceSlug(controller.app?.page.title ?? "dlway-model");
  const [name, setName] = useState<string | null>(null);
  const shown = name ?? publication?.target.split("/")[1] ?? slug;
  const busy = publishing?.destination === "huggingface-space";
  const ready = build.status === "ready" && !!build.bundle && !!build.report?.ok;
  const connected = connection?.state === "signed-in" || connection?.state === "token";
  const mismatch = !!publication && connection?.state === "signed-in" && publication.connection === "token";
  return (
    <Frame
      badge="HF"
      title="Hugging Face static Space"
      tag={publication ? <Tag tone="accent" filled mono={false}>Live</Tag> : undefined}
      description="Free for everyone. The Space is made in your own account, from this browser: nothing passes through DLWAY. Visitors run the model on their own device."
    >
      <HuggingFaceConnect needs="contribute-repos" purpose="to publish a Space" />
      {publication && <LiveLine publication={publication} />}
      {mismatch && <Callout tone="warn">This Space was published with a token, and a sign-in can only change what it created. To update it from here, use that token; or publish under another name.</Callout>}
      <NameField id="space-name" label="Space name" value={shown} onChange={setName} hint={`It becomes ${(connection && connection.state !== "none" && connection.account?.name) || "your-name"}/${spaceSlug(shown)}.`} />
      <div className="flex flex-wrap items-center gap-2">
        <HubButton variant="gradient" size="md" busy={busy} disabled={!ready || !connected || !!publishing} title={!ready ? "Publishing opens when the checks pass" : !connected ? "Connect Hugging Face first" : undefined} onClick={() => void controller.publishTo("huggingface-space", { name: shown })}>
          {busy ? (publishing?.message ?? "Publishing…") : publication && publication.target.split("/")[1] === spaceSlug(shown) ? "Publish new release" : "Publish"}
        </HubButton>
        {publication && (
          <HubButton variant="outline" size="md" disabled={!!publishing} onClick={() => void controller.unpublishFrom("huggingface-space")}>
            Unpublish
          </HubButton>
        )}
      </div>
      <Result controller={controller} destination="huggingface-space" />
    </Frame>
  );
}

/** The model, with its card, as a repository on the Hub: not an app. The connection is the one the Space's card makes. */
export function HuggingFaceModelDestination({ controller }: { controller: DeploymentController }) {
  const { working, publishing, build } = controller;
  const connection = useHfConnection();
  const publication = working?.deployment.publications["huggingface-model"];
  const slug = spaceSlug(controller.app?.page.title ?? "dlway-model");
  const [name, setName] = useState<string | null>(null);
  const shown = name ?? publication?.target.split("/")[1] ?? slug;
  const busy = publishing?.destination === "huggingface-model";
  const ready = build.status === "ready" && !!build.bundle && !!build.report?.ok;
  const connected = connection?.state === "signed-in" || connection?.state === "token";
  const account = (connection && connection.state !== "none" && connection.account?.name) || "your-name";
  return (
    <Frame
      badge="HF"
      title="Hugging Face model repository"
      tag={publication ? <Tag tone="accent" filled mono={false}>Published</Tag> : undefined}
      description="Publishes the model itself, with its card, as a repository in your account: for people who want the files, not the page. It uses the Hugging Face connection above. Hugging Face keeps every earlier version in the repository's history."
    >
      {publication && (
        <p className="flex flex-wrap items-center gap-x-2 text-[12.5px]">
          <a href={publication.url} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-[12px] text-primary underline-offset-2 hover:underline">
            {publication.url} ↗
          </a>
          <span className="text-muted-foreground">published {when(publication.publishedAt)}</span>
        </p>
      )}
      <NameField id="model-repo-name" label="Repository name" value={shown} onChange={setName} hint={`It becomes ${account}/${spaceSlug(shown)}, at ${modelRepoUrl(account, spaceSlug(shown)).replace("https://", "")}.`} />
      <div className="flex flex-wrap items-center gap-2">
        <HubButton variant="outline" size="md" busy={busy} disabled={!ready || !connected || !!publishing} title={!ready ? "Publishing opens when the checks pass" : !connected ? "Connect Hugging Face first" : undefined} onClick={() => void controller.publishTo("huggingface-model", { name: shown })}>
          {busy ? (publishing?.message ?? "Publishing…") : publication && publication.target.split("/")[1] === spaceSlug(shown) ? "Publish the model again" : "Publish the model"}
        </HubButton>
        {publication && (
          <HubButton variant="outline" size="md" disabled={!!publishing} onClick={() => void controller.unpublishFrom("huggingface-model")}>
            Delete the repository
          </HubButton>
        )}
      </div>
      <Result controller={controller} destination="huggingface-model" />
    </Frame>
  );
}

const APP_CHOICES = [
  { id: "gradio", label: "Gradio app", note: "a Gradio Space" },
  { id: "streamlit", label: "Streamlit app", note: "a Docker Space" },
  { id: "api", label: "REST API", note: "a Docker Space, served at /docs" },
] as const;

/** A Python app that is live on Keras, when the next release would run on ONNX Runtime: said, and left to the person, because nothing changes under a published app by itself. */
function SwitchNote({ publication, onnx }: { publication: { runsOn?: "onnx" | "keras"; publishedAt: number } | undefined; onnx: boolean }) {
  if (!publication || publication.runsOn === "onnx" || !onnx) return null;
  return (
    <Callout tone="neutral">
      The app that is live runs the model on Keras, which needs TensorFlow. The next release would run it on ONNX Runtime, which needs no TensorFlow and starts sooner, and gives the same answers (checked against TensorFlow.js before it was offered). Nothing changes until you publish again.
    </Callout>
  );
}

/** A Python app on a Hugging Face Space that runs it: Gradio as a Gradio Space, Streamlit and the API as Docker Spaces. Hugging Face sells the compute, and says so before it is tried. */
export function HuggingFaceAppDestination({ controller }: { controller: DeploymentController }) {
  const { working, publishing, build, pythonRuntime } = controller;
  const connection = useHfConnection();
  const publication = working?.deployment.publications["huggingface-app"];
  const support = build.bundle && !isHubBundle(build.bundle) ? pythonSupport(build.bundle.manifest.signature) : { ok: true };
  const [choice, setChoice] = useState<(typeof APP_CHOICES)[number]["id"] | null>(null);
  const target = choice ?? (publication?.variant as (typeof APP_CHOICES)[number]["id"] | undefined) ?? "gradio";
  const [name, setName] = useState<string | null>(null);
  const slug = spaceSlug(`${controller.app?.page.title ?? "dlway-model"}-${target}`);
  // Another app is another Space, so the name starts again from the page's title.
  const shown = name ?? (publication && publication.variant === target ? publication.target.split("/")[1] : slug);
  const busy = publishing?.destination === "huggingface-app";
  const ready = build.status === "ready" && !!build.bundle && !!build.report?.ok && !!pythonRuntime && support.ok;
  const connected = connection?.state === "signed-in" || connection?.state === "token";
  const account = (connection && connection.state !== "none" && connection.account?.name) || "your-name";
  return (
    <Frame
      badge="PY"
      title="Hugging Face Space running Python"
      tag={publication ? <Tag tone="accent" filled mono={false}>Live</Tag> : undefined}
      description={`The Gradio app, the Streamlit app or the API, running on a Hugging Face Space in your account, with the Hugging Face connection above. ${build.variants?.python ? "The Space runs the model on ONNX Runtime, a small install, so it builds in a minute or two." : "The Space runs the model on TensorFlow, so it takes a few minutes to build the first time."}`}
    >
      <Callout tone="warn">Hugging Face sells the compute these Spaces run on: creating a Gradio or Docker Space needs a paid plan (PRO, or Team or Enterprise for an organisation). A static Space, above, is free for everyone. Check your plan before you start.</Callout>
      {!support.ok && <Callout tone="warn">{(support as { reason?: string }).reason}</Callout>}
      <SwitchNote publication={publication} onnx={!!build.variants?.python} />
      <div role="radiogroup" aria-label="Which app" className="flex flex-wrap gap-2">
        {APP_CHOICES.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={target === option.id}
            onClick={() => (setChoice(option.id), setName(null))}
            className={cn("rounded-[10px] border px-3 py-1.5 text-left text-[12.5px] transition-colors", target === option.id ? "border-primary/60 bg-primary/[0.07] text-foreground" : "border-border text-muted-foreground hover:text-foreground")}
          >
            <span className="block font-semibold">{option.label}</span>
            <span className="block text-[11px] text-muted-foreground">{option.note}</span>
          </button>
        ))}
      </div>
      {publication && (
        <p className="flex flex-wrap items-center gap-x-2 text-[12.5px]">
          <a href={publication.url} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-[12px] text-primary underline-offset-2 hover:underline">
            {publication.url} ↗
          </a>
          <span className="text-muted-foreground">
            {publication.variant} app, published {when(publication.publishedAt)}
          </span>
        </p>
      )}
      {publication && publication.variant !== target && <Callout tone="neutral">This makes a new Space. The {publication.variant} Space you published before stays on Hugging Face until you delete it there, and this deployment will follow the new one.</Callout>}
      <NameField id="python-space-name" label="Space name" value={shown} onChange={setName} hint={`It becomes ${account}/${spaceSlug(shown)}.`} />
      <div className="flex flex-wrap items-center gap-2">
        <HubButton variant="outline" size="md" busy={busy} disabled={!ready || !connected || !!publishing} title={!support.ok ? "This model cannot run in Python" : !ready ? "Publishing opens when the checks pass" : !connected ? "Connect Hugging Face first" : undefined} onClick={() => void controller.publishTo("huggingface-app", { name: shown, target })}>
          {busy ? (publishing?.message ?? "Publishing…") : publication && publication.target.split("/")[1] === spaceSlug(shown) && publication.variant === target ? "Publish again" : "Publish"}
        </HubButton>
        {publication && (
          <HubButton variant="outline" size="md" disabled={!!publishing} onClick={() => void controller.unpublishFrom("huggingface-app")}>
            Delete the Space
          </HubButton>
        )}
      </div>
      <Result controller={controller} destination="huggingface-app" />
    </Frame>
  );
}

/** The Streamlit app pushed to a repository, for Streamlit Community Cloud to deploy from. Streamlit has no way to make an app from outside its own page, so the last step is the person's. */
export function StreamlitCloudDestination({ controller }: { controller: DeploymentController }) {
  const { working, publishing, build, pythonRuntime } = controller;
  const publication = working?.deployment.publications["github-repo"];
  const support = build.bundle && !isHubBundle(build.bundle) ? pythonSupport(build.bundle.manifest.signature) : { ok: true };
  const [name, setName] = useState<string | null>(null);
  const slug = repoSlug(`${controller.app?.page.title ?? "dlway-model"}-streamlit`);
  const shown = name ?? publication?.target.split("/")[1] ?? slug;
  const [token, setToken] = useState(() => gitHubConnection());
  useEffect(() => {
    const look = () => setToken(gitHubConnection());
    window.addEventListener("studio:githubChanged", look);
    window.addEventListener("focus", look);
    return () => {
      window.removeEventListener("studio:githubChanged", look);
      window.removeEventListener("focus", look);
    };
  }, []);
  const busy = publishing?.destination === "github-repo";
  const ready = build.status === "ready" && !!build.bundle && !!build.report?.ok && !!pythonRuntime && support.ok;
  const paste = publication ? `https://github.com/${publication.target}/blob/main/streamlit_app.py` : null;
  return (
    <Frame
      badge="ST"
      title="GitHub, then Streamlit Community Cloud"
      tag={publication ? <Tag tone="accent" filled mono={false}>Pushed</Tag> : token ? undefined : <Tag mono={false}>Token not set</Tag>}
      description={
        <>
          The Streamlit app pushed to a public repository in your account, with the token in Settings (the token needs {GITHUB_PERMISSIONS.replace(", Pages (write)", "")}). Streamlit has no way to make an app from outside its own page, so you finish there: nothing here is hosted by DLWAY.{" "}
          <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => requestOpenView({ view: "settings", tab: "git" })}>
            {token ? "Change the token in Settings" : "Add a token in Settings"}
          </button>
        </>
      }
    >
      {!support.ok && <Callout tone="warn">{(support as { reason?: string }).reason}</Callout>}
      <SwitchNote publication={publication} onnx={!!build.variants?.python} />
      {publication && paste && (
        <div className="flex flex-col gap-2 rounded-[10px] border border-border bg-foreground/[0.02] p-3 text-[12.5px] leading-relaxed">
          <p>
            Pushed to{" "}
            <a href={publication.url} target="_blank" rel="noopener noreferrer" className="font-mono text-[12px] text-primary underline-offset-2 hover:underline">
              {publication.target} ↗
            </a>
            . Now, on Streamlit:
          </p>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>
              Open{" "}
              <a href="https://share.streamlit.io/" target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline">
                share.streamlit.io ↗
              </a>{" "}
              and choose <span className="font-semibold text-foreground">Create app</span>.
            </li>
            <li>
              Choose <span className="font-semibold text-foreground">Paste GitHub URL</span> and paste this: <span className="font-mono text-[11.5px] text-foreground">{paste}</span> <CopyButton text={paste} label="Copy URL" />
            </li>
            <li>{build.variants?.python ? "Press Deploy. Streamlit installs ONNX Runtime, which takes a minute or two." : "Press Deploy. Streamlit installs TensorFlow, which takes a few minutes the first time."}</li>
          </ol>
        </div>
      )}
      <NameField id="streamlit-repo-name" label="Repository name" value={shown} onChange={setName} hint={`It becomes ${token?.username || "your-name"}/${repoSlug(shown)}.`} />
      <div className="flex flex-wrap items-center gap-2">
        <HubButton variant="outline" size="md" busy={busy} disabled={!ready || !token || !!publishing} title={!support.ok ? "This model cannot run in Python" : !ready ? "Publishing opens when the checks pass" : !token ? "Add a GitHub token in Settings first" : undefined} onClick={() => void controller.publishTo("github-repo", { name: shown })}>
          {busy ? (publishing?.message ?? "Pushing…") : publication && publication.target.split("/")[1] === repoSlug(shown) ? "Push the new release" : "Push to GitHub"}
        </HubButton>
      </div>
      <Result controller={controller} destination="github-repo" />
    </Frame>
  );
}

export function GitHubDestination({ controller }: { controller: DeploymentController }) {
  const { working, publishing, build } = controller;
  const publication = working?.deployment.publications["github-pages"];
  const slug = repoSlug(controller.app?.page.title ?? "dlway-model");
  const [name, setName] = useState<string | null>(null);
  const shown = name ?? publication?.target.split("/")[1] ?? slug;
  // The token lives in Settings; look at it again when it changes there.
  const [token, setToken] = useState(() => gitHubConnection());
  useEffect(() => {
    const look = () => setToken(gitHubConnection());
    window.addEventListener("studio:githubChanged", look);
    window.addEventListener("focus", look);
    return () => {
      window.removeEventListener("studio:githubChanged", look);
      window.removeEventListener("focus", look);
    };
  }, []);
  const busy = publishing?.destination === "github-pages";
  const ready = build.status === "ready" && !!build.bundle && !!build.report?.ok;
  return (
    <Frame
      badge="GH"
      title="GitHub Pages"
      tag={publication ? <Tag tone="accent" filled mono={false}>Live</Tag> : token ? undefined : <Tag mono={false}>Token not set</Tag>}
      description={
        <>
          A repository in your account, with Pages switched on, made from this browser with the token in Settings. The token needs {GITHUB_PERMISSIONS}.{" "}
          <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => requestOpenView({ view: "settings", tab: "git" })}>
            {token ? "Change the token in Settings" : "Add a token in Settings"}
          </button>
        </>
      }
    >
      {publication && <LiveLine publication={publication} />}
      <NameField id="repo-name" label="Repository name" value={shown} onChange={setName} hint={`It becomes ${token?.username || "your-name"}/${repoSlug(shown)}.`} />
      <div className="flex flex-wrap items-center gap-2">
        <HubButton variant="gradient" size="md" busy={busy} disabled={!ready || !token || !!publishing} title={!ready ? "Publishing opens when the checks pass" : !token ? "Add a GitHub token in Settings first" : undefined} onClick={() => void controller.publishTo("github-pages", { name: shown })}>
          {busy ? (publishing?.message ?? "Publishing…") : publication && publication.target.split("/")[1] === repoSlug(shown) ? "Publish new release" : "Publish"}
        </HubButton>
        {publication && (
          <HubButton variant="outline" size="md" disabled={!!publishing} onClick={() => void controller.unpublishFrom("github-pages")}>
            Switch Pages off
          </HubButton>
        )}
      </div>
      <Result controller={controller} destination="github-pages" />
    </Frame>
  );
}

export function ProjectFolderDestination({ controller }: { controller: DeploymentController }) {
  const { working, publishing, build } = controller;
  const publication = working?.deployment.publications["project-folder"];
  const [open, setOpen] = useState(() => getWorkspace().hasDiskAccess);
  useEffect(() => subscribeWorkspace((w) => setOpen(w.hasDiskAccess)), []);
  const folder = `deploy/${folderNameOf(working?.deployment.name ?? "model")}`;
  const busy = publishing?.destination === "project-folder";
  const ready = build.status === "ready" && !!build.bundle && !!build.report?.ok;
  return (
    <Frame badge="DIR" title="Project folder" description={open ? `Writes the files to ${folder}/ in your project, so your own source control and CI pick them up. The folder is replaced as a whole.` : "Writes the files into your project's own folder. This project is kept in the browser only; open a folder in the Explorer to use this."}>
      {publication && (
        <p className="text-[12.5px] text-muted-foreground">
          Last written to <span className="font-mono text-foreground/90">{publication.url}</span> {when(publication.publishedAt)}.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <HubButton variant="outline" size="md" busy={busy} disabled={!ready || !open || !!publishing} title={!open ? "No project folder is open" : !ready ? "Opens when the checks pass" : undefined} onClick={() => void controller.publishTo("project-folder")}>
          {busy ? (publishing?.message ?? "Writing…") : "Write to the project folder"}
        </HubButton>
      </div>
      <Result controller={controller} destination="project-folder" />
    </Frame>
  );
}

/** The link, the QR code and the embed code, for a site that is live. */
export function ShareCard({ controller }: { controller: DeploymentController }) {
  const { working, build, app } = controller;
  const live = working ? (working.deployment.publications["huggingface-space"] ?? working.deployment.publications["github-pages"]) : undefined;
  // The code is drawn here (lib/deploy/share/qr.ts): an SVG, no canvas and no package, the same on every device. An address too long for it says so instead of drawing a wrong code.
  const qr = useMemo(() => {
    if (!live) return null;
    try {
      return { url: live.url, image: `data:image/svg+xml;utf8,${encodeURIComponent(qrSvg(encodeQr(live.url), { label: `QR code for ${live.url}` }))}`, error: null as string | null };
    } catch (error) {
      return { url: live.url, image: "", error: error instanceof Error ? error.message : String(error) };
    }
  }, [live]);
  if (!build.bundle) return null;
  const address = live?.url;
  const card = async () => {
    if (!app) return;
    try {
      downloadBlob(await renderSocialCard(app), `${build.bundle?.stem ?? "model"}-social-card.png`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <Card className="space-y-3 p-4">
      <SectionHeader level={3} title="Share it" description={address ? "The page is live. These are for sharing it and for putting it in another page." : "Once the page is live, its link, a QR code and the embed code are here. Until then, put its address in place of YOUR-SITE."} />
      {address && (
        <div className="flex flex-wrap items-center gap-4">
          {qr?.url === address && qr.image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qr.image} alt={`QR code for ${address}`} width={96} height={96} className="rounded-md border border-border bg-white p-1" />
          )}
          {qr?.error && <p className="max-w-[220px] text-[11.5px] text-muted-foreground">{qr.error}</p>}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <p className="flex items-center gap-2 text-[12.5px]">
              <a href={address} target="_blank" rel="noopener noreferrer" className="min-w-0 break-all font-mono text-[12px] text-primary underline-offset-2 hover:underline">
                {address}
              </a>
              <CopyButton text={address} label="Copy link" />
            </p>
            <div className="flex flex-wrap gap-2">
              <HubButton size="sm" variant="outline" onClick={() => void card()}>
                Social card
              </HubButton>
            </div>
          </div>
        </div>
      )}
      <Caption>iframe</Caption>
      <CodeBlock code={isHubBundle(build.bundle) ? hubIframeSnippet(build.bundle, address) : iframeSnippet(build.bundle.manifest, address)} />
      {!isHubBundle(build.bundle) && (
        <>
          <Caption>Web component</Caption>
          <CodeBlock code={widgetSnippet(address)} />
        </>
      )}
      {address && <p className={cn("text-[11.5px] text-muted-foreground")}>A social card is the picture a shared link shows. Upload it next to the page and set its address under App → “Picture shown when the link is shared”.</p>}
    </Card>
  );
}
