// The hand-off to DLWAY Desktop: the `dlway://` link the Web Studio opens once a portable project is in the project's folder, how it tells whether anything
// answered, and the commands that do the same thing by hand when nothing did (docs/project-format.md, "Opening in the Desktop").
//
// The link carries ids and never paths (a path is private to the computer, and the Web does not know the Desktop's): `dlway://open?project=<id>&run=<run-id>`.
// The Desktop finds the folder from its own registry of `dlway.json` ids, or asks the person to pick it once and remembers it. Nothing here needs the
// Desktop to exist: a browser with no handler for the scheme simply does nothing, which is what "no answer" below detects.

/** The scheme the Desktop registers. */
export const DESKTOP_SCHEME = "dlway";

/** How long to wait for the page to lose focus (the browser's "open this app?" prompt, or the app coming up) before saying nothing answered. */
export const LAUNCH_ANSWER_MS = 2000;

export interface DesktopTarget {
  /** The project's `dlway.json` id. */
  projectId: string;
  /** The pending run to start, when there is one. */
  runId?: string | null;
}

/** The link that opens a project (and a run of it) in the Desktop. */
export function desktopUrl({ projectId, runId }: DesktopTarget): string {
  const query = new URLSearchParams({ project: projectId });
  if (runId) query.set("run", runId);
  return `${DESKTOP_SCHEME}://open?${query.toString()}`;
}

/** The inverse of `desktopUrl`: the ids in a link, or null when it is not one of ours. The Desktop's parser must agree with this one. */
export function parseDesktopUrl(url: string): DesktopTarget | null {
  const match = /^dlway:\/\/open\?(.*)$/.exec(url);
  if (!match) return null;
  const query = new URLSearchParams(match[1]);
  const projectId = query.get("project");
  if (!projectId) return null;
  return { projectId, runId: query.get("run") };
}

/** The commands to run by hand, made to use the GPU: the same list the export shows, with `--device cuda` on the training command. */
export function gpuCommands(commands: readonly string[]): string[] {
  return commands.map((command) => (/runner\/train\.py\b/.test(command) && !/--device\b/.test(command) ? `${command} --device cuda` : command));
}

export type LaunchResult = "answered" | "no-answer";

export interface LaunchEnvironment {
  window: Pick<Window, "addEventListener" | "removeEventListener" | "setTimeout" | "clearTimeout">;
  document: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
  /** Opens the link. The default is a click on a hidden anchor, which leaves the Studio page where it is. */
  navigate?: (url: string) => void;
  timeoutMs?: number;
}

function clickAnchor(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Opens the link and says whether anything seems to have answered. A browser does not report whether a custom scheme has a handler, so this watches what
 * a handler does to the page: the browser's "open DLWAY Desktop?" prompt or the app coming forward takes focus away (`blur`, `visibilitychange` to hidden,
 * `pagehide`). If none of that happens within `timeoutMs` the result is `no-answer`. It is a heuristic, so callers keep the by-hand commands in view
 * either way.
 */
export function launchDesktop(url: string, environment?: Partial<LaunchEnvironment>): Promise<LaunchResult> {
  const win = environment?.window ?? window;
  const doc = environment?.document ?? document;
  const navigate = environment?.navigate ?? clickAnchor;
  const timeoutMs = environment?.timeoutMs ?? LAUNCH_ANSWER_MS;
  return new Promise<LaunchResult>((resolve) => {
    let finished = false;
    let timer: ReturnType<Window["setTimeout"]> | null = null;
    const finish = (result: LaunchResult) => {
      if (finished) return;
      finished = true;
      if (timer !== null) win.clearTimeout(timer);
      win.removeEventListener("blur", onAnswer);
      win.removeEventListener("pagehide", onAnswer);
      doc.removeEventListener("visibilitychange", onVisibility);
      resolve(result);
    };
    const onAnswer = () => finish("answered");
    const onVisibility = () => {
      if (doc.visibilityState === "hidden") finish("answered");
    };
    win.addEventListener("blur", onAnswer);
    win.addEventListener("pagehide", onAnswer);
    doc.addEventListener("visibilitychange", onVisibility);
    timer = win.setTimeout(() => finish("no-answer"), timeoutMs);
    try {
      navigate(url);
    } catch {
      finish("no-answer");
    }
  });
}
