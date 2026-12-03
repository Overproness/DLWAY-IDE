// The rules a Hub page has beyond a trained model's page: the model's status and progress, a conversation, names marked in a text, boxes on a picture, the sound
// controls. They are placed before the person's own CSS, so theirs wins. Written against the same variables as the rest of the page.

export const HUB_CSS = `
.dlway-app .status{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:14px;font-size:13px;color:var(--muted)}
.dlway-app .status progress{flex:1;min-width:120px;margin-top:0}
.dlway-app .status button{padding:6px 12px;font-size:13px}
.dlway-app .hint{color:var(--muted);font-size:12px;margin:4px 0 0}
.dlway-app .pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media (max-width:520px){.dlway-app .pair{grid-template-columns:1fr}}
.dlway-app details.settings{margin-top:16px;border:1px solid var(--line);border-radius:var(--radius);padding:8px 12px;background:var(--card)}
.dlway-app details.settings summary{cursor:pointer;font-size:13px;font-weight:600}
.dlway-app .written{white-space:pre-wrap;font:inherit;font-size:15px;line-height:1.5}
.dlway-app .result .actions{margin-top:10px}
.dlway-app .result .actions button{padding:5px 12px;font-size:13px}
.dlway-app .entities{line-height:2.1;font-size:16px;margin:0}
.dlway-app mark.entity{--hue:230;background:hsl(var(--hue) 80% 55% / .2);color:inherit;border-radius:4px;padding:2px 4px;box-decoration-break:clone}
.dlway-app mark.entity small{margin-left:5px;font-size:10px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:hsl(var(--hue) 60% 38%)}
.dlway-app[data-theme="dark"] mark.entity small{color:hsl(var(--hue) 80% 72%)}
.dlway-app .passage{margin:12px 0 0;line-height:1.6}
.dlway-app .figure{position:relative;display:inline-block;max-width:100%;margin:2px 0 8px}
.dlway-app .figure img{display:block;max-width:100%;max-height:420px;border-radius:var(--radius)}
.dlway-app .box{--hue:230;position:absolute;border:2px solid hsl(var(--hue) 80% 50%);border-radius:3px;pointer-events:none}
.dlway-app .box span{position:absolute;left:-2px;bottom:100%;background:hsl(var(--hue) 80% 40%);color:#fff;font-size:11px;line-height:1.3;padding:1px 5px;white-space:nowrap;border-radius:3px 3px 0 0}
.dlway-app .chunks{margin:10px 0 0;padding:0;list-style:none;font-size:14px}
.dlway-app .chunks li{padding:3px 0;border-top:1px solid var(--line)}
.dlway-app .stamp{display:inline-block;min-width:92px;color:var(--muted);font-variant-numeric:tabular-nums;font-size:12px}
.dlway-app .chat{display:flex;flex-direction:column;gap:10px;margin-top:6px}
.dlway-app .bubble{max-width:88%;padding:10px 14px;border-radius:var(--radius);white-space:pre-wrap;line-height:1.5;font-size:15px}
.dlway-app .bubble.user{align-self:flex-end;background:var(--accent);color:var(--accent-fg)}
.dlway-app .bubble.assistant{align-self:flex-start;background:var(--card);border:1px solid var(--line)}
.dlway-app .composer{display:flex;gap:10px;align-items:flex-end;margin-top:12px}
.dlway-app .composer textarea{margin-top:0;min-height:56px}
.dlway-app .sound{border:2px dashed var(--line);border-radius:var(--radius);padding:18px;text-align:center;color:var(--muted);background:var(--card);margin-top:6px}
.dlway-app .sound button{margin:6px 4px 0}
.dlway-app .sound audio{width:100%;margin-top:12px}
.dlway-app .recording{color:var(--bad);font-weight:600}
`;
