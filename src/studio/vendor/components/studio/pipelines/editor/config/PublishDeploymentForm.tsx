"use client";

// The settings of the step that publishes a deployment: which deployment, and where. What the page looks like, how the model runs and where it is live are kept on the deployment itself
// (Deployment → Publish), which is why the step only names it.

import { useId, useMemo } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { DEFAULT_VERIFY_WAIT_SECONDS, DESTINATION_WORDS, type PublishAdapterConfig } from "@/lib/pipelines/adapters/publishAdapter";
import { listDeployments } from "@/lib/deploy/records";
import { PUBLISH_DESTINATIONS } from "@/lib/pipelines/schemas";

const FieldLabel = ({ children, htmlFor }: { children: string; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
  </Label>
);

const APPS = [
  { id: "gradio", label: "Gradio app (a Gradio Space)" },
  { id: "streamlit", label: "Streamlit app (a Docker Space)" },
  { id: "api", label: "REST API (a Docker Space)" },
] as const;

export function PublishDeploymentForm({ config, modelConnected, decisionConnected, update }: { config: PublishAdapterConfig; modelConnected: boolean; decisionConnected: boolean; update: (config: PublishAdapterConfig) => void }) {
  const id = useId();
  // Only deployments of a model that was trained here: the others are published from the Deployment section.
  const deployments = useMemo(() => listDeployments(config.projectId).filter((d) => !d.hub && !d.onnx), [config.projectId]);
  const chosen = deployments.find((d) => d.asset.id === config.deploymentId);
  const live = chosen?.publications[config.destination];

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Sends a deployment&rsquo;s newest build to the place it is live, so a retrain can keep a page, a Space or a repository up to date. It builds from what you set on the deployment and runs the same checks; if one fails, nothing is sent and
        what is live stays as it is.
      </p>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-deployment`}>Deployment</FieldLabel>
        <select id={`${id}-deployment`} className={hubSelectClass} value={config.deploymentId} onChange={(e) => update({ ...config, deploymentId: e.target.value })}>
          <option value="">Choose one…</option>
          {deployments.map((d) => (
            <option key={d.asset.id} value={d.asset.id}>
              {d.name}
            </option>
          ))}
        </select>
        {deployments.length === 0 && <p className="text-[11px] text-muted-foreground">There is no deployment of a model you trained yet. Open Deployment and press Deploy beside a model first.</p>}
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-destination`}>Send it to</FieldLabel>
        <select id={`${id}-destination`} className={hubSelectClass} value={config.destination} onChange={(e) => update({ ...config, destination: e.target.value as PublishAdapterConfig["destination"] })}>
          {PUBLISH_DESTINATIONS.map((destination) => (
            <option key={destination} value={destination}>
              {DESTINATION_WORDS[destination][0].toUpperCase() + DESTINATION_WORDS[destination].slice(1)}
            </option>
          ))}
        </select>
        {live && <p className="text-[11px] text-muted-foreground">It is live there now, at {live.url}. This replaces it.</p>}
      </div>

      {config.destination === "huggingface-app" && (
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-app`}>Which app</FieldLabel>
          <select id={`${id}-app`} className={hubSelectClass} value={config.app ?? ""} onChange={(e) => update({ ...config, app: (e.target.value || undefined) as PublishAdapterConfig["app"] })}>
            <option value="">Choose one…</option>
            {APPS.map((app) => (
              <option key={app.id} value={app.id}>
                {app.label}
              </option>
            ))}
          </select>
          <p className="text-[10px] text-muted-foreground">Hugging Face needs a paid plan to create a Gradio or Docker Space.</p>
        </div>
      )}

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-name`}>Name (optional)</FieldLabel>
        <Input id={`${id}-name`} value={config.name ?? ""} onChange={(e) => update({ ...config, name: e.target.value || undefined })} placeholder="as it is live now, or from the page's title" className="h-8 text-xs" />
      </div>

      {(config.destination === "huggingface-space" || config.destination === "huggingface-app" || config.destination === "github-pages") && (
        <div className="space-y-1.5 rounded-md border border-border bg-card/55 p-2.5">
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5" checked={!!config.verify} onChange={(e) => update({ ...config, verify: e.target.checked ? { onUnhealthy: "rollBack" } : undefined })} />
            <span>
              Check that it is up after sending it
              <span className="block text-[10px] text-muted-foreground">
                A Space can fail to build and a Pages site can fail to deploy minutes after the files went through. The step asks {config.destination === "github-pages" ? "GitHub" : "Hugging Face"} until it says the place is running, and
                fails if it says it is not (waiting, if it is still building, for up to {config.verify?.waitSeconds ?? DEFAULT_VERIFY_WAIT_SECONDS} seconds).
              </span>
            </span>
          </label>
          {config.verify && (
            <div className="space-y-1 pl-6">
              <FieldLabel htmlFor={`${id}-unhealthy`}>If it is not working</FieldLabel>
              <select id={`${id}-unhealthy`} className={hubSelectClass} value={config.verify.onUnhealthy ?? "rollBack"} onChange={(e) => update({ ...config, verify: { ...config.verify, onUnhealthy: e.target.value as "keep" | "rollBack" } })}>
                <option value="rollBack">Put the release that was live before back</option>
                <option value="keep">Leave the new one where it is</option>
              </select>
              <FieldLabel htmlFor={`${id}-wait`}>Wait up to (seconds)</FieldLabel>
              <Input
                id={`${id}-wait`}
                type="number"
                min={5}
                max={1800}
                value={config.verify.waitSeconds ?? ""}
                onChange={(e) => update({ ...config, verify: { ...config.verify, waitSeconds: e.target.value ? Math.max(5, Math.min(1800, Math.floor(Number(e.target.value)))) : undefined } })}
                placeholder={String(DEFAULT_VERIFY_WAIT_SECONDS)}
                className="h-8 text-xs"
              />
            </div>
          )}
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        {modelConnected ? "The connected model replaces the deployment's, once it has been published." : "No model is connected, so the deployment's own model is built again and sent."}{" "}
        {decisionConnected ? "A quality gate is connected: nothing is sent unless it approved this model." : "Connect a Quality Gate's decision to send only models that pass it."}
      </p>
      <p className="text-[10px] text-muted-foreground">
        Hugging Face is reached with the connection kept in this browser. A token you pasted does not run out, so a scheduled run can use it; a sign-in lasts a few hours, and a run you started yourself asks you to sign in again. GitHub uses the token in
        Settings. This step is never retried by itself.
      </p>
    </>
  );
}
