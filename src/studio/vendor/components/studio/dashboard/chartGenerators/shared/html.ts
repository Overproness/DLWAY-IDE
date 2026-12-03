import { DARK_BG, TEXT_DIM } from "./theme";

// Helper for chart types that render as styled HTML (tables, KPI tiles)
// instead of SVG. The iframe harness (ChartArea.buildD3Iframe) only clears
// the <svg> and any ".d3-tooltip" between re-renders, so HTML-based charts
// must own a single persistent container and clear it themselves on every
// render() call (render() re-runs on data change AND on resize).
//
// The root gets an EXPLICIT background/text color (DARK_BG/TEXT_DIM) rather
// than "transparent": these resolve to CSS custom properties (see theme.ts)
// that ChartArea.buildD3Iframe sets on the iframe document's :root to match
// the app's actual light/dark theme, so this stays readable and in sync
// with the rest of the app either way — left "transparent" the tile's own
// background would show through instead, which is white in light mode and
// makes near-white TEXT_BRIGHT text on row labels effectively invisible.
export const htmlRootSnippet = `
let root = document.getElementById("html-root");
if (!root) {
  root = document.createElement("div");
  root.id = "html-root";
  root.style.width = "100%";
  root.style.height = "100%";
  root.style.overflow = "auto";
  root.style.background = "${DARK_BG}";
  root.style.color = "${TEXT_DIM}";
  document.getElementById("chart-inner").appendChild(root);
}
root.innerHTML = "";
svg.style.display = "none";
root.style.display = "block";
`.trim();

/** Charts that fall back to SVG on a later render must restore default svg display + hide the html root. */
export const htmlRootHideSnippet = `
const _root = document.getElementById("html-root");
if (_root) _root.style.display = "none";
svg.style.display = "block";
`.trim();
