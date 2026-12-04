"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CircleStop,
  CloudCog,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  Server,
  Unplug,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { OWN_COMPUTE_LABEL, REMOTE_COMPUTE_OPTIONS } from "@/lib/runtime/computeOptions";
import { connectionLabel } from "@/lib/runtime/jupyter/connection";
import type { RemoteRuntimeProvider, RemoteTransport } from "@/lib/runtime/jupyter/types";
import { useRemoteRuntimeStore } from "@/lib/runtime/remoteRuntimeStore";

interface RemoteRuntimeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The provider whose steps to show first, when the person picked one from the "Run Python on" menu. */
  provider?: RemoteRuntimeProvider;
}

type TransportChoice = "auto" | RemoteTransport;

function statusCopy(status: ReturnType<typeof useRemoteRuntimeStore.getState>["status"]) {
  if (status === "ready") return "Ready";
  if (status === "running") return "Running";
  if (status === "connecting") return "Connecting";
  if (status === "reconnecting") return "Reconnecting";
  if (status === "error") return "Needs attention";
  return "Not connected";
}

/** How to get a URL from each provider, shown one at a time above the URL field. */
const PROVIDER_GUIDES: Record<RemoteRuntimeProvider, { steps: string[]; note?: string; link?: { href: string; text: string }; urlLabel: string }> = {
  kaggle: {
    steps: [
      "Start a Kaggle notebook session. Turn on a GPU and Internet in its settings if you need them.",
      "Open Run → Kaggle Jupyter Server.",
      "Copy the VS Code Compatible URL (not the Colab one) and paste it below.",
    ],
    note: "The URL expires when the Kaggle session ends. Disconnecting here does not stop the session or its quota use.",
    link: { href: "https://www.kaggle.com/docs/notebooks", text: "Kaggle guide" },
    urlLabel: "Kaggle Jupyter Server URL",
  },
  colab: {
    steps: [
      "Hosted Colab runtimes sign in with Google, so they have no URL you can paste here yet.",
      "What works today: run a Jupyter server on your own machine as a Colab local runtime, allow this app's origin, and paste that server's URL below.",
      "Or download a notebook from DLWAY (Model Builder's Code tab, or Fine-Tune's script panel) and upload it to Colab.",
    ],
    link: { href: "https://research.google.com/colaboratory/local-runtimes.html", text: "Colab local runtimes" },
    urlLabel: "Local runtime URL",
  },
  jupyter: {
    steps: [
      "Any token-authenticated Jupyter Server or JupyterLab works: your own GPU machine, a lab or university server, or a cloud VM.",
      "Copy the server URL with its token and paste it below.",
    ],
    note: "A server on this machine or your local network connects directly and must allow this app's origin.",
    link: { href: "https://jupyter-server.readthedocs.io/en/latest/operators/public-server.html", text: "Setup guide" },
    urlLabel: "Jupyter server URL",
  },
};

export function RemoteRuntimeDialog({ open, onOpenChange, provider }: RemoteRuntimeDialogProps) {
  const config = useRemoteRuntimeStore((state) => state.config);
  const kernel = useRemoteRuntimeStore((state) => state.kernel);
  const status = useRemoteRuntimeStore((state) => state.status);
  const error = useRemoteRuntimeStore((state) => state.error);
  const connect = useRemoteRuntimeStore((state) => state.connect);
  const reconnect = useRemoteRuntimeStore((state) => state.reconnect);
  const restart = useRemoteRuntimeStore((state) => state.restart);
  const interrupt = useRemoteRuntimeStore((state) => state.interrupt);
  const disconnect = useRemoteRuntimeStore((state) => state.disconnect);
  const setSyncProject = useRemoteRuntimeStore((state) => state.setSyncProject);
  const pullFile = useRemoteRuntimeStore((state) => state.pullFile);
  const hydrate = useRemoteRuntimeStore((state) => state.hydrate);

  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [transport, setTransport] = useState<TransportChoice>("auto");
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [remotePath, setRemotePath] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [pulling, setPulling] = useState(false);
  const [choice, setChoice] = useState<RemoteRuntimeProvider>(provider ?? "kaggle");

  useEffect(() => { void hydrate(); }, [hydrate]);
  // Each time the dialog opens from a provider in the menu, show that provider's steps.
  const [openedFor, setOpenedFor] = useState(open ? provider : undefined);
  const openKey = open ? provider : undefined;
  if (openKey !== openedFor) {
    setOpenedFor(openKey);
    if (openKey) setChoice(openKey);
  }
  const label = useMemo(() => config ? connectionLabel(config) : OWN_COMPUTE_LABEL, [config]);
  const guide = PROVIDER_GUIDES[choice];
  const busy = submitting || status === "connecting" || status === "reconnecting";

  const handleConnect = async () => {
    setSubmitting(true);
    try {
      await connect(url, {
        token,
        transport: transport === "auto" ? undefined : transport,
        syncProject: syncEnabled,
      });
      setToken("");
      const attached = useRemoteRuntimeStore.getState().config;
      toast.success(attached ? `Connected. Python now runs on ${connectionLabel(attached)}` : "Connected");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Could not connect to Jupyter");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePull = async () => {
    if (!remotePath.trim() || !localPath.trim()) return;
    setPulling(true);
    try {
      await pullFile(remotePath.trim(), localPath.trim());
      toast.success(`Saved ${localPath.trim()} to the project`);
      setRemotePath("");
      setLocalPath("");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Could not pull the remote file");
    } finally {
      setPulling(false);
    }
  };

  const handleKernelAction = async (action: "reconnect" | "restart") => {
    try {
      if (action === "reconnect") await reconnect();
      else await restart();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : `Could not ${action} the kernel`);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-2xl gap-0 overflow-y-auto p-0">
        <DialogHeader className="border-b border-studio-border px-4 py-4 text-left sm:px-6 sm:py-5">
          <DialogTitle className="flex items-center gap-2 text-base">
            <CloudCog className="h-4 w-4 text-primary" />
            Where Python runs
          </DialogTitle>
          <DialogDescription className="max-w-[62ch] text-xs leading-relaxed">
            Whatever compute you have works. Python runs on your own compute (this device) until you connect Kaggle, Colab or any Jupyter server; the project, editor and outputs stay in DLWAY either way.
          </DialogDescription>
        </DialogHeader>

        {config ? (
          <div className="space-y-5 p-4 sm:p-6">
            <div className="flex items-start justify-between gap-4 rounded-xl bg-muted p-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${status === "ready" ? "bg-success" : status === "running" ? "bg-primary animate-pulse" : status === "error" ? "bg-destructive" : "bg-warning animate-pulse"}`} />
                  <span className="text-sm font-semibold">{label}</span>
                  <Badge variant="outline" className="h-5 text-[10px]">{statusCopy(status)}</Badge>
                </div>
                <p className="mt-1 truncate text-[11px] text-muted-foreground">{config.baseUrl}</p>
                <p className="mt-2 font-mono text-[10px] text-muted-foreground">
                  {kernel ? `${kernel.name} · ${kernel.id.slice(0, 12)}` : "Waiting for a kernel"} · {config.transport} transport
                </p>
              </div>
              <Server className="h-5 w-5 shrink-0 text-muted-foreground" />
            </div>

            {error && (
              <div className="flex gap-2 rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {status === "running" && (
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void interrupt()}>
                  <CircleStop className="mr-1.5 h-3.5 w-3.5" /> Stop
                </Button>
              )}
              {(status === "error" || status === "disconnected") && (
                <Button size="sm" className="h-8 text-xs" onClick={() => void handleKernelAction("reconnect")}>
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Reconnect
                </Button>
              )}
              <Button variant="outline" size="sm" className="h-8 text-xs" disabled={busy || status === "running" || !kernel} onClick={() => void handleKernelAction("restart")}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Restart kernel
              </Button>
              <Button variant="ghost" size="sm" className="h-8 text-xs text-muted-foreground" onClick={disconnect}>
                <Unplug className="mr-1.5 h-3.5 w-3.5" /> Switch to your own compute
              </Button>
            </div>

            <div className="border-t border-studio-border pt-5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-medium">Sync project files before Python runs</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    Changed text files are uploaded to a private <code className="font-mono">.dlway</code> workspace on the kernel. Remote files never overwrite the project unless you pull one below.
                  </p>
                </div>
                <Switch
                  checked={config.syncProject}
                  onCheckedChange={(checked) => setSyncProject(checked)}
                  aria-label="Sync project files"
                />
              </div>

              <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <Input aria-label="Remote file path" value={remotePath} onChange={(event) => setRemotePath(event.target.value)} placeholder="From server root, e.g. .dlway/my-project/output.txt" className="h-8 text-xs" />
                <Input aria-label="Destination project path" value={localPath} onChange={(event) => setLocalPath(event.target.value)} placeholder="Project path, e.g. models/model.json" className="h-8 text-xs" />
                <Button variant="outline" size="sm" className="h-8 text-xs" disabled={pulling || !remotePath.trim() || !localPath.trim()} onClick={() => void handlePull()}>
                  {pulling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save to project"}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-5 p-4 sm:space-y-6 sm:p-6">
            <div className="space-y-3">
              <div role="radiogroup" aria-label="Where your compute is" className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
                {REMOTE_COMPUTE_OPTIONS.map((option) => (
                  <button
                    key={option.provider}
                    type="button"
                    role="radio"
                    aria-checked={choice === option.provider}
                    onClick={() => setChoice(option.provider)}
                    className={`h-8 rounded-md text-xs font-medium transition-colors ${
                      choice === option.provider ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {option.name}
                  </button>
                ))}
              </div>
              <ol className="list-decimal space-y-1 pl-5 text-[11px] leading-relaxed text-muted-foreground">
                {guide.steps.map((step) => <li key={step}>{step}</li>)}
              </ol>
              {(guide.note || guide.link) && (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {guide.note}{guide.note && guide.link ? " " : ""}
                  {guide.link && (
                    <a href={guide.link.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                      {guide.link.text} <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="jupyter-url" className="text-xs">{guide.urlLabel}</Label>
              <Input
                id="jupyter-url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://…/?token=…"
                className="h-10 font-mono text-xs"
                autoComplete="off"
              />
              <p className="text-[11px] text-muted-foreground">Paste a full VS Code-compatible URL. A JSON connection value with <code className="font-mono">url</code> and <code className="font-mono">token</code> also works.</p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="jupyter-token" className="text-xs">Token override <span className="text-muted-foreground">(optional)</span></Label>
                <Input id="jupyter-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Leave blank when included in URL" className="h-9 text-xs" autoComplete="off" />
              </div>
              <div className="space-y-2">
                <Label id="jupyter-transport-label" className="text-xs">Connection path</Label>
                <Select value={transport} onValueChange={(value) => setTransport(value as TransportChoice)}>
                  <SelectTrigger aria-labelledby="jupyter-transport-label" className="h-9 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Automatic (recommended)</SelectItem>
                    <SelectItem value="relay">Secure server relay</SelectItem>
                    <SelectItem value="direct">Direct browser connection</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <label className="flex items-center justify-between gap-4 rounded-lg bg-muted px-3 py-2.5">
              <span>
                <span className="block text-xs font-medium">Sync project files</span>
                <span className="block text-[10px] text-muted-foreground">Upload changed text files before each Python run</span>
              </span>
              <Switch aria-label="Sync project files" checked={syncEnabled} onCheckedChange={setSyncEnabled} />
            </label>

            {error && (
              <div className="flex gap-2 rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <Button className="h-9 w-full text-xs" disabled={busy || !url.trim()} onClick={() => void handleConnect()}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
              Connect
            </Button>

            <p className="text-[10px] leading-relaxed text-muted-foreground">
              The secret is stored only for this browser tab. Relay mode sends it, code, and synced files through DLWAY&apos;s server in transit. A remote kernel can execute arbitrary code and read its filesystem. Only connect servers you trust.
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
