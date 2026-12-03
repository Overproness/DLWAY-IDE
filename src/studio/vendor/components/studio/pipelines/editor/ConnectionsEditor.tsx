"use client";
import type { Edge, Node } from "@xyflow/react";
import { portsOf } from "@/lib/pipelines/adapters/registry";
import { currentWire, wireChoices } from "@/lib/pipelines/graph/connections";
import { PORT_LABELS } from "@/lib/pipelines/operations/operationInfo";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import type { OperationNodeData } from "./graphMapping";

interface ConnectionsEditorProps {
  node: Node<OperationNodeData>;
  nodes: Node<OperationNodeData>[];
  edges: Edge[];
  /** What each step is called. */
  names: Map<string, string>;
  /** Wires `source`'s output into this step's `port` (replacing what fed it), or disconnects it when `source` is null. */
  onWire: (port: string, source: { nodeId: string; port: string } | null) => void;
}

const portLabel = (port: string) => PORT_LABELS[port] ?? port;

/** The connections of one step as form fields: for each input, a list of the outputs that could feed it, and a note of where its outputs go. Everything the
 *  canvas does by dragging a wire, without a mouse (and readable by a screen reader). */
export function ConnectionsEditor({ node, nodes, edges, names, onWire }: ConnectionsEditorProps) {
  const ports = portsOf(node.data.operationId, node.data.config);
  const wireNodes = nodes.map((n) => ({ id: n.id, operationId: n.data.operationId, config: n.data.config }));
  const inputs = ports?.inputs ?? [];
  const outputs = ports?.outputs ?? [];
  const nameOf = (id: string) => names.get(id) ?? id;

  if (inputs.length === 0 && outputs.length === 0) return null;

  return (
    <div className="space-y-2" data-testid={`connections-${node.id}`}>
      {inputs.map((input) => {
        const current = currentWire(edges, node.id, input.name);
        const choices = wireChoices(wireNodes, edges, node.id, input.name);
        const value = current ? `${current.source}\u0000${current.sourceHandle ?? "output"}` : "";
        const id = `wire-${node.id}-${input.name}`;
        return (
          <div key={input.name}>
            <label htmlFor={id} className="block text-[11px] text-muted-foreground">
              {inputs.length > 1 ? `Input “${portLabel(input.name)}”` : "Input"} <span className="text-[10px]">({input.kind}{input.required ? "" : ", optional"})</span>
            </label>
            <select
              id={id}
              className={`${hubSelectClass} mt-0.5 w-full`}
              value={value}
              onChange={(e) => {
                if (e.target.value === "") return onWire(input.name, null);
                const [source, port] = e.target.value.split("\u0000");
                onWire(input.name, { nodeId: source, port });
              }}
            >
              <option value="">{input.required ? "Not connected" : "Not connected (optional)"}</option>
              {/* the current source stays selectable even if it would no longer be offered */}
              {current && !choices.some((c) => c.nodeId === current.source && c.port === (current.sourceHandle ?? "output")) && <option value={value}>{nameOf(current.source)} · {portLabel(current.sourceHandle ?? "output")}</option>}
              {choices.map((c) => (
                <option key={`${c.nodeId}:${c.port}`} value={`${c.nodeId}\u0000${c.port}`}>
                  {nameOf(c.nodeId)} · {portLabel(c.port)}
                </option>
              ))}
            </select>
          </div>
        );
      })}
      {outputs.length > 0 && (
        <ul className="space-y-0.5 text-[11px] text-muted-foreground">
          {outputs.map((output) => {
            const feeds = edges.filter((e) => e.source === node.id && (e.sourceHandle ?? "output") === output.name).map((e) => `${nameOf(e.target)} · ${portLabel(e.targetHandle ?? "primary")}`);
            return (
              <li key={output.name}>
                Output {outputs.length > 1 ? `“${portLabel(output.name)}” ` : ""}
                <span className="text-[10px]">({output.kind})</span> feeds: <span className="text-foreground/90">{feeds.length > 0 ? feeds.join(", ") : "nothing yet"}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
