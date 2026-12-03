// Studio's views and the URL each one lives at. The shell (components/studio/StudioShell.tsx)
// keeps every visited view mounted and only swaps which one is shown, so these URLs are written
// with the History API instead of being navigated to: the address bar, a reload and back/forward
// all follow the view without the workspace being rebuilt.

import { SITE_NAME } from "@/lib/site";

export type StudioView =
  | "projects"
  | "code"
  | "search"
  | "git"
  | "copilot"
  | "model"
  | "experiments"
  | "data"
  | "connections"
  | "prepflow"
  | "pipelines"
  | "research"
  | "dashboard"
  | "deploy"
  | "finetune"
  | "settings";

export const STUDIO_ROOT = "/studio";

const VIEW_PATHS: Record<StudioView, string> = {
  projects: "projects",
  code: "explorer",
  search: "explorer/search",
  git: "explorer/source-control",
  copilot: "explorer/copilot",
  model: "model-builder",
  experiments: "experiments",
  data: "datahub",
  connections: "datahub/connections",
  prepflow: "datahub/prepflow",
  pipelines: "pipelines",
  research: "research",
  dashboard: "dashboard",
  deploy: "deployment",
  finetune: "fine-tune",
  settings: "settings",
};

export const VIEW_TITLES: Record<StudioView, string> = {
  projects: "Projects",
  code: "Explorer",
  search: "Search",
  git: "Source Control",
  copilot: "AI Copilot",
  model: "Model Builder",
  experiments: "Experiments",
  data: "Data Hub",
  connections: "Connections",
  prepflow: "PrepFlow",
  pipelines: "Pipelines",
  research: "Research",
  dashboard: "Dashboard",
  deploy: "Deployment",
  finetune: "Fine-Tune",
  settings: "Settings",
};

/** A view's page title, before the site name is appended. */
export function studioTitle(view: StudioView): string {
  return `${VIEW_TITLES[view]} · Studio`;
}

/** The full tab title. The same string the route's metadata produces, so a switch made in the page and a fresh load agree. */
export function studioDocumentTitle(view: StudioView): string {
  return `${studioTitle(view)} | ${SITE_NAME}`;
}

/** Tools that belong to a module and are only offered in the sidebar while that module is open. */
const MODULE_OF: Partial<Record<StudioView, StudioView>> = {
  search: "code",
  git: "code",
  copilot: "code",
  connections: "data",
  prepflow: "data",
};

/** The sidebar module a view sits in: itself, unless it is one of a module's own tools. */
export function moduleOf(view: StudioView): StudioView {
  return MODULE_OF[view] ?? view;
}

export function isStudioView(value: unknown): value is StudioView {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(VIEW_PATHS, value);
}

export interface StudioLocation {
  view: StudioView;
  /** What follows the view's own path, e.g. the open section of Settings. */
  rest: string | null;
}

export function studioPath(view: StudioView, rest?: string | null): string {
  return `${STUDIO_ROOT}/${VIEW_PATHS[view]}${rest ? `/${encodeURIComponent(rest)}` : ""}`;
}

// Longest path first, so "explorer/search" is tried before "explorer".
const BY_PATH = (Object.entries(VIEW_PATHS) as [StudioView, string][]).sort((a, b) => b[1].length - a[1].length);

/** The view a Studio URL names; null for the bare root or a path that names none. */
export function parseStudioPath(pathname: string | null | undefined): StudioLocation | null {
  if (!pathname?.startsWith(STUDIO_ROOT)) return null;
  const tail = pathname.slice(STUDIO_ROOT.length).replace(/^\/+|\/+$/g, "");
  if (!tail) return null;
  // The account page used to be a view of its own.
  if (tail === "account") return { view: "settings", rest: "profile" };
  for (const [view, path] of BY_PATH) {
    if (tail === path) return { view, rest: null };
    if (tail.startsWith(`${path}/`)) {
      const rest = tail.slice(path.length + 1).split("/")[0];
      return { view, rest: rest ? decodeURIComponent(rest) : null };
    }
  }
  return null;
}
