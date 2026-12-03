// Network analysis as Transform steps. Graph Analysis turns a table of ties (who is linked to whom, and how strongly) into a table of people with their degree, betweenness, closeness, PageRank, connected component and Louvain
// community: KNIME's Network Analyzer and Centrality nodes, Gephi-style statistics. Shortest Paths lists, for a chosen starting node, how far every other node is and the route there.

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { betweenness, buildGraph, closeness, components, degrees, louvain, modularity, pageRank, pathTo, shortestPaths, type Edge } from "../../../../graph/graph";

type Params = Record<string, unknown>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));

function edgesOf(df: DataFrame, p: Params): { edges: Edge[]; skipped: number } {
  const find = (name: string, what: string): Column => {
    const c = df.columns.find((x) => x.name === name);
    if (!c) throw new Error(name === "" ? `Pick the ${what} column.` : `There is no column "${name}".`);
    return c;
  };
  const source = find(first(p.sourceColumn), "source");
  const target = find(first(p.targetColumn), "target");
  const weight = first(p.weightColumn) ? find(first(p.weightColumn), "weight") : null;
  const edges: Edge[] = [];
  let skipped = 0;
  for (let i = 0; i < df.rowCount; i++) {
    const a = source.values[i];
    const b = target.values[i];
    if (a === null || a === undefined || a === "" || b === null || b === undefined || b === "") {
      skipped++;
      continue;
    }
    const w = weight ? Number(weight.values[i]) : 1;
    edges.push({ source: String(a), target: String(b), weight: Number.isFinite(w) ? w : 1 });
  }
  return { edges, skipped };
}

function stateless(def: { id: string; name: string; description: string; paramsSchema: Transform["paramsSchema"]; validateParams?: (p: Params) => string | null; transform: (df: DataFrame, p: Params) => TransformResult }): void {
  const tool: Transform<Params, Record<string, never>> = {
    id: def.id,
    name: def.name,
    category: "featureEngineering",
    priority: 7,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: def.paramsSchema,
    ...(def.validateParams ? { validateParams: def.validateParams } : {}),
    fit: () => ({}),
    transform: (df, params) => def.transform(df, params),
    fitTransform(df, params) {
      return { result: this.transform(df, params, {}), state: {} };
    },
  };
  registerTransform(tool);
}

const graphColumns = {
  sourceColumn: { type: "columns" as const, label: "From (who or what is linked)", columnRole: "input" as const, minColumns: 1, maxColumns: 1 },
  targetColumn: { type: "columns" as const, label: "To", columnRole: "input" as const, minColumns: 1, maxColumns: 1 },
  weightColumn: { type: "columns" as const, label: "Strength of the tie (optional; each row counts 1 without it)", columnRole: "input" as const, minColumns: 0, maxColumns: 1, acceptedColumnTypes: ["float64" as const, "int64" as const] },
  directed: { type: "boolean" as const, label: "A tie goes one way, from → to", default: false },
};

stateless({
  id: "graph-analysis",
  name: "Graph Analysis",
  description: "From a table of ties to a table of nodes: how many ties each has, how often it lies between others (betweenness), how close it is to the rest (closeness), its PageRank, connected component and community (Louvain).",
  paramsSchema: {
    properties: {
      ...graphColumns,
      distances: { type: "boolean", label: "Read the strengths as distances for betweenness and closeness (shorter = closer)", default: false },
      resolution: { type: "number", label: "Community size (above 1 finds more, smaller communities)", default: 1, minimum: 0.1 },
    },
    required: ["sourceColumn", "targetColumn"],
  },
  validateParams: (p) => (first(p.sourceColumn) && first(p.targetColumn) ? null : "Pick the two columns that hold the ends of each tie."),
  transform(df, p) {
    const { edges, skipped } = edgesOf(df, p);
    if (edges.length === 0) throw new Error("There are no ties: every row has an empty end.");
    const directed = p.directed === true;
    const g = buildGraph(edges, directed);
    const weighted = p.distances === true;
    const d = degrees(g);
    const community = louvain(g, typeof p.resolution === "number" ? p.resolution : 1);
    const comp = components(g);
    const strength = g.out.map((l, i) => l.reduce((s, [j, w]) => s + (!directed && j === i ? 2 * w : w), 0) + (directed ? g.in[i].reduce((s, [, w]) => s + w, 0) : 0));
    const col = (name: string, type: ColumnType, values: CellValue[]): Column => ({ name, type, values });
    const cols: Column[] = [
      col("node", "string", g.nodes),
      col("degree", "int64", d.degree),
      ...(directed ? [col("in_degree", "int64", d.inDegree), col("out_degree", "int64", d.outDegree)] : []),
      col("strength", "float64", strength),
      col("degree_centrality", "float64", d.centrality),
      col("betweenness", "float64", betweenness(g, weighted, true)),
      col("closeness", "float64", closeness(g, weighted)),
      col("pagerank", "float64", pageRank(g)),
      col("component", "int64", comp),
      col("community", "int64", community),
    ];
    const diagnostics = [`${g.nodes.length} nodes, ${g.edgeCount} ties${skipped ? `, ${skipped} rows with an empty end left out` : ""}`, `${new Set(comp).size} connected component${new Set(comp).size === 1 ? "" : "s"}, ${new Set(community).size} communities (modularity ${modularity(g, community, typeof p.resolution === "number" ? p.resolution : 1).toFixed(4)})`];
    return { df: { rowCount: g.nodes.length, columns: cols }, diagnostics };
  },
});

stateless({
  id: "shortest-paths",
  name: "Shortest Paths",
  description: "From one starting node, how far every other node is (in steps, or in total distance) and the route there. Replaces the table with that result.",
  paramsSchema: {
    properties: {
      ...graphColumns,
      from: { type: "string", label: "Starting node", default: "" },
      distances: { type: "boolean", label: "Read the strengths as distances (otherwise every tie is one step)", default: false },
    },
    required: ["sourceColumn", "targetColumn", "from"],
  },
  validateParams: (p) => (first(p.sourceColumn) && first(p.targetColumn) ? (text(p.from) !== "" ? null : "Say which node to start from.") : "Pick the two columns that hold the ends of each tie."),
  transform(df, p) {
    const { edges } = edgesOf(df, p);
    const g = buildGraph(edges, p.directed === true);
    const start = g.index.get(text(p.from));
    if (start === undefined) throw new Error(`"${text(p.from)}" is not a node of the graph.`);
    const weighted = p.distances === true;
    const paths = shortestPaths(g, start, weighted);
    const hops = shortestPaths(g, start, false);
    const order = g.nodes.map((_, i) => i).sort((a, b) => paths.distance[a] - paths.distance[b] || a - b);
    const route = (i: number): string | null => {
      const r = pathTo(paths, start, i);
      return r ? r.map((k) => g.nodes[k]).join(" > ") : null;
    };
    return {
      df: {
        rowCount: order.length,
        columns: [
          { name: "node", type: "string", values: order.map((i) => g.nodes[i]) },
          { name: "distance", type: "float64", values: order.map((i) => (paths.distance[i] === Infinity ? null : paths.distance[i])) },
          { name: "steps", type: "int64", values: order.map((i) => (hops.distance[i] === Infinity ? null : hops.distance[i])) },
          { name: "previous", type: "string", values: order.map((i) => (paths.previous[i] >= 0 ? g.nodes[paths.previous[i]] : null)) },
          { name: "path", type: "string", values: order.map(route) },
        ],
      },
      diagnostics: [`${paths.distance.filter((d) => d !== Infinity).length - 1} of ${g.nodes.length - 1} other nodes can be reached from ${text(p.from)}`],
    };
  },
});

void registerTransform;
