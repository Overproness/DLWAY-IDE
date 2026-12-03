// What is worth knowing before a Hugging Face model's page goes public, that is not wrong enough to stop it: anything personal the examples hold, a missing statement of limits, the model
// being fetched from a place the publisher does not control. Pure, so it runs whenever anything changes.

import type { AppSpec } from "../app/spec";
import { personalDataIn, type ReviewItem } from "../checks/review";
import type { TargetId } from "../targets";
import type { HubBundle } from "./bundle";

export function reviewHubBundle({ bundle, app, targets }: { bundle: HubBundle; app: AppSpec; targets: TargetId[] }): ReviewItem[] {
  const items: ReviewItem[] = [];
  const typed: [string, string][] = [
    ...app.examples.flatMap((e) => [...Object.values(e.values ?? {}).map((v) => String(v)), e.text ?? ""].map((t): [string, string] => [`the example "${e.label}"`, t])),
    ["the description", app.page.description],
    ["the disclaimer", app.disclaimer],
    ["the footer", app.footer],
    ["the model card", Object.values(app.card).join("\n")],
  ];
  const hit = typed.map(([where, text]) => ({ where, kinds: personalDataIn(text) })).find((h) => h.kinds.length > 0);
  if (hit) items.push({ id: "personal-data", severity: "warning", message: `${hit.where[0].toUpperCase()}${hit.where.slice(1)} holds what looks like ${hit.kinds.join(" and ")}. A published page is public.`, fix: { label: "Review the examples", tab: "app", section: "examples" } });

  if (!app.card.license.trim()) items.push({ id: "no-licence", severity: "info", message: "The page states no licence for the model. Say which one the model has, so others know what they may do with it.", fix: { label: "Add one", tab: "app", section: "card" } });
  if (!app.card.limits.trim()) items.push({ id: "no-limits", severity: "info", message: "The page does not say where the model falls short. A pretrained model is trained on data you did not choose; say what you know of its limits.", fix: { label: "Say where it does", tab: "app", section: "card" } });

  const { hub } = bundle.manifest;
  if (hub.weights === "hub") {
    items.push({
      id: "hub-weights",
      severity: "info",
      message: hub.revision
        ? `The page loads ${hub.modelId} from Hugging Face at commit ${hub.revision.slice(0, 7)}, so it does not change if the model's owner changes it. If the owner deletes it, the page stops working; copy the model's files into the page to avoid that.`
        : `The page loads the latest ${hub.modelId} from Hugging Face, so it changes when the model's owner changes it, and stops working if they delete it.`,
      fix: { label: "See the model", tab: "inputs" },
    });
  }
  if (targets.includes("singleFile") && hub.weights === "bundle") {
    items.push({ id: "hub-single-file", severity: "warning", message: "As one file the page would carry the model's weights written as text, a third larger than they are. The folder is the better form for a model with its weights copied in.", fix: { label: "See the targets", tab: "targets" } });
  }
  return items;
}
