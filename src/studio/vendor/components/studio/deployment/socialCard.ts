// The picture a link to the page shows when it is shared (the "social card"): the page's title and tagline on its accent colour, 1200 by 630. Drawn here from the
// app description, downloaded by the person, and put next to the page's files by them; the page's description says where to set its address.

import type { AppSpec } from "@/lib/deploy/app/spec";
import { contrastColor } from "@/lib/deploy/runtime/styles";

export const SOCIAL_CARD_SIZE = { width: 1200, height: 630 } as const;

function wrap(context: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (context.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1].replace(/\s+\S*$/, "")}…`;
    return kept;
  }
  return lines;
}

/** The card as a PNG. */
export async function renderSocialCard(app: AppSpec): Promise<Blob> {
  const { width, height } = SOCIAL_CARD_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot draw the card.");
  const ink = contrastColor(app.look.accent);
  context.fillStyle = app.look.accent;
  context.fillRect(0, 0, width, height);
  // A soft shade across the card, so a flat colour reads as a designed picture.
  const shade = context.createLinearGradient(0, 0, width, height);
  shade.addColorStop(0, "rgba(255,255,255,0.14)");
  shade.addColorStop(1, "rgba(0,0,0,0.22)");
  context.fillStyle = shade;
  context.fillRect(0, 0, width, height);

  context.fillStyle = ink;
  context.textBaseline = "alphabetic";
  context.font = "700 84px system-ui, -apple-system, 'Segoe UI', sans-serif";
  const title = wrap(context, app.page.title, width - 160, 2);
  title.forEach((line, i) => context.fillText(line, 80, 230 + i * 100));
  context.globalAlpha = 0.85;
  context.font = "400 40px system-ui, -apple-system, 'Segoe UI', sans-serif";
  const tagline = wrap(context, app.page.tagline, width - 160, 2);
  tagline.forEach((line, i) => context.fillText(line, 80, 230 + title.length * 100 + 20 + i * 54));
  context.font = "500 28px system-ui, -apple-system, 'Segoe UI', sans-serif";
  context.fillText("Runs in your browser · nothing you enter is sent anywhere", 80, height - 70);
  context.globalAlpha = 1;
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The card could not be made."))), "image/png"));
}
