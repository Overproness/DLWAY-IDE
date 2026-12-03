// The page's stylesheet. One set of rules written against variables, with the variables set from the app description (accent, corner
// radius, theme), then the person's own CSS last so it wins. Every rule starts with `.dlway-app`, so the page can sit inside another
// page (the widget keeps it in a shadow root as well) without leaking either way.

import type { AppSpec } from "../app/spec";

const RADIUS: Record<AppSpec["look"]["radius"], string> = { sharp: "2px", soft: "8px", round: "16px" };

/** Black or white, whichever reads better on this colour. */
export function contrastColor(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? "#0f172a" : "#ffffff";
}

const LIGHT = "--bg:#ffffff;--fg:#0f172a;--muted:#64748b;--card:#f8fafc;--line:#cbd5e1;--bar:#e2e8f0;--bad:#b91c1c;--warn-bg:#fef3c7;--warn-fg:#92400e";
const DARK = "--bg:#0f1117;--fg:#f8fafc;--muted:#94a3b8;--card:#111827;--line:#334155;--bar:#1e293b;--bad:#fca5a5;--warn-bg:#3b2f0a;--warn-fg:#fcd34d";

export function styleSheetText(spec: AppSpec, options: { fullPage: boolean }): string {
  const { accent, radius, theme } = spec.look;
  const vars = `--accent:${accent};--accent-fg:${contrastColor(accent)};--radius:${RADIUS[radius]}`;
  return `
.dlway-app{${LIGHT};${vars};color-scheme:light;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg);background:var(--bg);line-height:1.45;${options.fullPage ? "min-height:100vh;" : ""}}
.dlway-app[data-theme="dark"]{${DARK};color-scheme:dark}
${theme === "auto" ? `@media (prefers-color-scheme:dark){.dlway-app[data-theme="auto"]{${DARK};color-scheme:dark}}` : ""}
${options.fullPage ? "body{margin:0}" : ""}
.dlway-app *{box-sizing:border-box}
.dlway-app [hidden]{display:none!important}
.dlway-app .page{max-width:720px;margin:0 auto;padding:28px 20px 40px}
.dlway-app .brand{display:flex;align-items:center;gap:12px}
.dlway-app .brand img{width:44px;height:44px;border-radius:var(--radius);object-fit:cover}
.dlway-app h1{font-size:26px;line-height:1.2;margin:0}
.dlway-app h2{font-size:18px;margin:20px 0 6px}
.dlway-app h3{font-size:16px;margin:16px 0 4px}
.dlway-app h4{font-size:14px;margin:12px 0 4px}
.dlway-app .tagline{color:var(--muted);margin:6px 0 0;font-size:15px}
.dlway-app .meta,.dlway-app .note{color:var(--muted);font-size:13px}
.dlway-app .privacy{color:var(--muted);font-size:13px;margin:10px 0 0}
.dlway-app .block{margin-top:22px}
.dlway-app .block>h2.title{font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);margin:0 0 8px}
.dlway-app .prose p{margin:8px 0}
.dlway-app .prose ul,.dlway-app .prose ol{margin:8px 0;padding-left:22px}
.dlway-app .prose a{color:var(--accent)}
.dlway-app .prose code,.dlway-app .code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.92em;background:var(--card);border:1px solid var(--line);border-radius:4px;padding:0 4px}
.dlway-app label.field{display:block;margin-top:14px;font-size:14px;font-weight:600}
.dlway-app label.field .help{display:block;color:var(--muted);font-size:12px;font-weight:400}
.dlway-app label.field .unit{color:var(--muted);font-weight:400}
.dlway-app input[type=number],.dlway-app input[type=text],.dlway-app input[type=date],.dlway-app select,.dlway-app textarea{width:100%;border:1px solid var(--line);border-radius:var(--radius);background:var(--card);color:var(--fg);padding:10px 12px;margin-top:5px;font:inherit;font-weight:400}
.dlway-app textarea{min-height:110px;resize:vertical}
.dlway-app input:focus-visible,.dlway-app select:focus-visible,.dlway-app textarea:focus-visible,.dlway-app button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dlway-app .slider{display:flex;align-items:center;gap:12px;margin-top:8px}
.dlway-app .slider input[type=range]{flex:1;accent-color:var(--accent)}
.dlway-app .slider output{min-width:56px;text-align:right;font-variant-numeric:tabular-nums;font-size:14px;font-weight:600}
.dlway-app .switch{display:flex;align-items:center;gap:10px;margin-top:8px;font-weight:400}
.dlway-app .switch input{width:18px;height:18px;accent-color:var(--accent)}
.dlway-app button{border:1px solid transparent;border-radius:var(--radius);background:var(--accent);color:var(--accent-fg);padding:10px 18px;font:inherit;font-weight:600;cursor:pointer}
.dlway-app button.secondary{background:transparent;color:var(--fg);border-color:var(--line);font-weight:500}
.dlway-app button.chip{padding:5px 12px;font-size:13px;font-weight:500;border-radius:999px;background:var(--card);color:var(--fg);border-color:var(--line)}
.dlway-app button:disabled{opacity:.5;cursor:not-allowed}
.dlway-app .actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
.dlway-app .chips{display:flex;gap:8px;flex-wrap:wrap}
.dlway-app .drop{border:2px dashed var(--line);border-radius:var(--radius);padding:22px;text-align:center;color:var(--muted);background:var(--card);margin-top:6px}
.dlway-app .drop.over{border-color:var(--accent)}
.dlway-app .drop button{margin:6px 4px 0}
.dlway-app img.preview{display:block;max-width:100%;max-height:260px;border-radius:var(--radius);margin:12px auto 0}
.dlway-app .result{border:1px solid var(--line);border-radius:var(--radius);background:var(--card);padding:14px 16px}
.dlway-app .result+.result{margin-top:10px}
.dlway-app .result h3.name{font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);margin:0 0 8px}
.dlway-app .big{font-size:28px;font-weight:700;line-height:1.2}
.dlway-app .row{display:flex;align-items:center;gap:10px;margin-top:7px;font-size:14px}
.dlway-app .row .name{width:112px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dlway-app .row .track{flex:1;height:14px;border-radius:7px;background:var(--bar);overflow:hidden}
.dlway-app .row .fill{height:100%;background:var(--accent)}
.dlway-app .row .pct{width:58px;text-align:right;font-variant-numeric:tabular-nums;font-size:13px}
.dlway-app .empty{border:1px dashed var(--line);border-radius:var(--radius);padding:18px;color:var(--muted);font-size:14px;text-align:center}
.dlway-app .error{color:var(--bad);margin-top:12px;font-size:14px}
.dlway-app .warn{background:var(--warn-bg);color:var(--warn-fg);border-radius:var(--radius);padding:9px 12px;margin-top:12px;font-size:13px}
.dlway-app progress{width:100%;height:8px;accent-color:var(--accent);margin-top:8px}
.dlway-app table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}
.dlway-app th,.dlway-app td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
.dlway-app .scroll{overflow-x:auto;border:1px solid var(--line);border-radius:var(--radius)}
.dlway-app dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:8px 0;font-size:14px}
.dlway-app dt{color:var(--muted)}
.dlway-app dd{margin:0}
.dlway-app pre{white-space:pre-wrap;margin:0;font-size:13px}
.dlway-app .disclaimer{font-size:13px;color:var(--muted);border-left:3px solid var(--line);padding-left:12px}
.dlway-app footer{margin-top:32px;padding-top:14px;border-top:1px solid var(--line);color:var(--muted);font-size:13px}
.dlway-app .capture{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.78);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:16px}
.dlway-app .capture video{max-width:100%;max-height:70vh;border-radius:var(--radius);background:#000}
.dlway-app .visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.dlway-app .why{margin-top:12px}
.dlway-app .why-view{border:1px solid var(--line);border-radius:var(--radius);padding:12px 16px;font-size:14px}
.dlway-app .why-view p{margin:6px 0}
.dlway-app ul.effects{list-style:none;margin:8px 0;padding:0}
.dlway-app ul.effects .row .name{width:38%;flex:none}
.dlway-app ul.effects .row .pct{width:72px;flex:none}
.dlway-app .split{position:relative;flex:1;min-width:48px;height:12px;border-radius:6px;background:var(--bar);overflow:hidden}
.dlway-app .split>div{position:absolute;top:0;bottom:0}
.dlway-app .split>.up{left:50%;background:var(--accent)}
.dlway-app .split>.down{right:50%;background:var(--bad)}
.dlway-app .marked{line-height:2}
.dlway-app .marked span{border-radius:3px;padding:1px 2px}
.dlway-app .heatmap{position:relative;width:fit-content;max-width:100%;margin:8px auto}
.dlway-app .heatmap img{display:block;width:240px;max-width:100%;max-height:320px;object-fit:contain;image-rendering:auto}
.dlway-app .heatmap .heat{position:absolute;inset:0;display:grid}
.dlway-app .heat>div{background:rgba(255,122,0,.62)}
${spec.look.customCss}
`;
}
