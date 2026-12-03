// lib/export/appBundle.ts
// An app is the dashboard packaged for the people who will only read it: each audience (Executive, Regional, Analyst) gets a folder of its own with just the pages meant for it, joined by a menu of those pages
// alone, and nothing of the other audiences' pages in it. It is plain files — HTML with the page pictures and any tables beside them — that open from a disk or a web server with nothing to install, and the
// whole app is one zip. An audience can be photographed as a role (masked columns stay masked), which is the caller's part: this module only lays out what it is given.
import { strToU8, zipSync } from "fflate";

export interface AppTable {
  title: string;
  columns: string[];
  rows: (string | number | boolean | null)[][];
}

export interface AppPage {
  id: string;
  name: string;
  description?: string;
  /** The page as a picture. */
  png?: Uint8Array;
  /** What the picture says, for people who cannot see it. */
  alt?: string;
  /** Numbers behind the page, shown as tables under it (a reader that cannot read the picture still has them). */
  tables?: AppTable[];
  text?: string[];
  hidden?: boolean;
}

export interface AppAudience {
  id: string;
  name: string;
  /** The pages this audience gets, in the order of its menu. */
  pageIds: string[];
  /** The page it opens on (the first when not set). */
  landing?: string;
  /** The role the pages were photographed as, noted in the file so it is known which view was packaged. */
  role?: string;
  note?: string;
}

export interface AppDefinition {
  name: string;
  description?: string;
  audiences: AppAudience[];
}

export interface AppBundle {
  files: Record<string, Uint8Array>;
  /** Things the author should know: a page that doesn't exist, a hidden page left out, an audience with nothing in it. */
  problems: string[];
  /** The folder of each audience. */
  folders: Record<string, string>;
}

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A name as a file or folder name: letters and digits, one dash between, and a number added when two would be alike. */
export function slug(name: string, taken: Set<string> = new Set()): string {
  const base = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "page";
  let out = base;
  for (let n = 2; taken.has(out); n++) out = `${base}-${n}`;
  taken.add(out);
  return out;
}

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;margin:0;color:#1b1f24;background:#fff}header{padding:12px 20px;border-bottom:1px solid #d0d7de}h1{font-size:1.25rem;margin:0}nav{padding:8px 20px;border-bottom:1px solid #d0d7de}nav ul{list-style:none;margin:0;padding:0;display:flex;gap:16px;flex-wrap:wrap}nav a{color:#0b5cad;text-decoration:none}nav a[aria-current="page"]{font-weight:700;border-bottom:2px solid #0b5cad}main{padding:16px 20px}img{max-width:100%;height:auto;border:1px solid #d0d7de}table{border-collapse:collapse;margin:12px 0}caption{text-align:left;font-weight:600;padding:4px 0}th,td{border:1px solid #d0d7de;padding:4px 8px;text-align:left}footer{padding:12px 20px;color:#57606a;font-size:.8rem}@media print{nav{display:none}}`;

function table(t: AppTable): string {
  const cell = (v: string | number | boolean | null): string => escapeHtml(v === null ? "" : String(v));
  return `<table><caption>${escapeHtml(t.title)}</caption><thead><tr>${t.columns.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join("")}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((v) => `<td>${cell(v)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

function shell(title: string, appName: string, nav: string, body: string, footer: string): string {
  return `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><header><h1>${escapeHtml(appName)}</h1></header>${nav}<main>${body}</main><footer>${footer}</footer></body></html>\n`;
}

/** The files of the app: an index that lists the audiences, and for each audience a folder with its pages. */
export function buildApp(definition: AppDefinition, pagesFor: readonly AppPage[] | ((audience: AppAudience) => readonly AppPage[]), options: { builtAt?: Date } = {}): AppBundle {
  const files: Record<string, Uint8Array> = {};
  const problems: string[] = [];
  const folders: Record<string, string> = {};
  const takenFolders = new Set<string>();
  const stamp = (options.builtAt ?? new Date()).toISOString().slice(0, 10);
  const manifest: { name: string; description?: string; builtAt: string; audiences: { name: string; folder: string; role?: string; landing: string; pages: { name: string; file: string }[] }[] } = {
    name: definition.name,
    ...(definition.description ? { description: definition.description } : {}),
    builtAt: stamp,
    audiences: [],
  };
  const put = (path: string, text: string) => { files[path] = strToU8(text); };

  for (const audience of definition.audiences) {
    // the pages of an audience shown as a role are not the pages of another: the caller may give each its own
    const byId = new Map((typeof pagesFor === "function" ? pagesFor(audience) : pagesFor).map((p) => [p.id, p]));
    const wanted: AppPage[] = [];
    for (const id of audience.pageIds) {
      const page = byId.get(id);
      if (!page) { problems.push(`${audience.name}: the page “${id}” is not in the dashboard any more.`); continue; }
      if (page.hidden) { problems.push(`${audience.name}: “${page.name}” is a hidden page, so it was left out.`); continue; }
      if (!wanted.includes(page)) wanted.push(page);
    }
    if (wanted.length === 0) { problems.push(`${audience.name} has no pages, so it was left out.`); continue; }
    const folder = slug(audience.name, takenFolders);
    folders[audience.id] = folder;
    const takenFiles = new Set<string>(["index"]);
    const fileOf = new Map<string, string>();
    for (const page of wanted) fileOf.set(page.id, slug(page.name, takenFiles));
    const landingPage = wanted.find((p) => p.id === audience.landing) ?? wanted[0];
    const landingFile = `${fileOf.get(landingPage.id)}.html`;
    for (const page of wanted) {
      const file = fileOf.get(page.id)!;
      const nav = `<nav aria-label="Pages of ${escapeHtml(audience.name)}"><ul>${wanted.map((p) => `<li><a href="${fileOf.get(p.id)}.html"${p.id === page.id ? ' aria-current="page"' : ""}>${escapeHtml(p.name)}</a></li>`).join("")}</ul></nav>`;
      let body = `<h2>${escapeHtml(page.name)}</h2>`;
      if (page.description) body += `<p>${escapeHtml(page.description)}</p>`;
      if (page.png) {
        files[`${folder}/images/${file}.png`] = page.png;
        body += `<figure><img src="images/${file}.png" alt="${escapeHtml(page.alt ?? `The page ${page.name}`)}" /></figure>`;
      }
      for (const line of page.text ?? []) body += `<p>${escapeHtml(line)}</p>`;
      for (const t of page.tables ?? []) body += table(t);
      const footer = `For ${escapeHtml(audience.name)}${audience.role ? ` (as ${escapeHtml(audience.role)})` : ""} · ${stamp}${audience.note ? ` · ${escapeHtml(audience.note)}` : ""}`;
      put(`${folder}/${file}.html`, shell(`${page.name} — ${audience.name} — ${definition.name}`, definition.name, nav, body, footer));
    }
    // the audience's own front door goes to its landing page
    put(`${folder}/index.html`, `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8" /><meta http-equiv="refresh" content="0; url=${landingFile}" /><title>${escapeHtml(audience.name)} — ${escapeHtml(definition.name)}</title></head><body><p><a href="${landingFile}">Open ${escapeHtml(audience.name)}</a></p></body></html>\n`);
    manifest.audiences.push({ name: audience.name, folder, ...(audience.role ? { role: audience.role } : {}), landing: landingFile, pages: wanted.map((p) => ({ name: p.name, file: `${fileOf.get(p.id)}.html` })) });
  }

  const list = manifest.audiences.map((a) => `<li><a href="${a.folder}/index.html">${escapeHtml(a.name)}</a> — ${a.pages.length} page${a.pages.length === 1 ? "" : "s"}</li>`).join("");
  put("index.html", shell(definition.name, definition.name, "", `${definition.description ? `<p>${escapeHtml(definition.description)}</p>` : ""}<h2>Choose who you are</h2><ul>${list}</ul>`, `Built ${stamp}`));
  put("app.json", JSON.stringify(manifest, null, 2));
  return { files, problems, folders };
}

/** One audience's folder alone, as a zip to hand to those people (it has nothing of the other audiences). */
export function audienceZip(bundle: AppBundle, audienceId: string): Uint8Array | null {
  const folder = bundle.folders[audienceId];
  if (!folder) return null;
  const own: Record<string, Uint8Array> = {};
  for (const [path, bytes] of Object.entries(bundle.files)) if (path.startsWith(`${folder}/`)) own[path.slice(folder.length + 1)] = bytes;
  return zipSync(own);
}

/** The whole app as one zip. */
export function appZip(bundle: AppBundle): Uint8Array {
  return zipSync(bundle.files);
}
