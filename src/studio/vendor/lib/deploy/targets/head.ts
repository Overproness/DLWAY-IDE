// The part of a page that is not the app: its title, language, description, the card a shared link shows, the colour of the browser's
// toolbar, and the tags that make it installable. Written from the app description and escaped as attribute text, because a title is
// whatever a person typed.

import { safeImageUrl, type AppSpec } from "../app/spec";
import { escapeHtml } from "./html";

/** The first sentence-sized piece of the page's own words, for a search result or a link preview. */
export function pageSummary(spec: AppSpec): string {
  const own = spec.page.tagline.trim() || spec.page.description.replace(/[#*_`>\[\]()-]+/g, " ").replace(/\s+/g, " ").trim();
  return own.slice(0, 200);
}

/** The `<head>` lines for a page, before its scripts. */
export function headTags(spec: AppSpec, options: { installable: boolean }): string[] {
  const title = escapeHtml(spec.page.title);
  const summary = escapeHtml(pageSummary(spec));
  const image = safeImageUrl(spec.page.socialImage);
  return [
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    ...(summary ? [`<meta name="description" content="${summary}">`] : []),
    `<meta name="theme-color" content="${escapeHtml(spec.look.accent)}">`,
    `<meta property="og:title" content="${title}">`,
    ...(summary ? [`<meta property="og:description" content="${summary}">`] : []),
    '<meta property="og:type" content="website">',
    ...(image ? [`<meta property="og:image" content="${escapeHtml(image)}">`] : []),
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
    ...(options.installable ? ['<link rel="manifest" href="manifest.webmanifest">', '<link rel="icon" href="icon.svg" type="image/svg+xml">'] : []),
  ];
}
