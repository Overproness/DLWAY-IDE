// Network analysis on an edge table: degree, betweenness and closeness centrality, PageRank, connected components, communities by Louvain modularity, and shortest paths (breadth-first, or Dijkstra when the weights are distances).
// Pure functions over a small graph object. The references are NetworkX's degree_centrality, betweenness_centrality, closeness_centrality (the Wasserman–Faust improvement for graphs that are not connected), pagerank,
// connected_components, modularity and shortest_path_length.

export interface Edge {
  source: string;
  target: string;
  /** How strong the tie is (a count of interactions, say). For shortest paths it is read as a distance when asked to be. */
  weight: number;
}

export interface Graph {
  directed: boolean;
  nodes: string[];
  index: Map<string, number>;
  /** out[i]: [neighbour, weight][] (for an undirected graph, both directions are present). */
  out: [number, number][][];
  /** in[i]: who points at i (the same as `out` for an undirected graph). */
  in: [number, number][][];
  edgeCount: number;
}

export function buildGraph(edges: readonly Edge[], directed: boolean): Graph {
  const index = new Map<string, number>();
  const nodes: string[] = [];
  const idOf = (name: string): number => {
    let i = index.get(name);
    if (i === undefined) {
      i = nodes.length;
      index.set(name, i);
      nodes.push(name);
    }
    return i;
  };
  // Repeated edges between the same pair are added together (their weights sum); an undirected pair counts once whichever way it was written.
  const merged = new Map<string, { a: number; b: number; w: number }>();
  for (const e of edges) {
    const a = idOf(e.source);
    const b = idOf(e.target);
    const [x, y] = directed || a <= b ? [a, b] : [b, a];
    const key = `${x}\u0001${y}`;
    const m = merged.get(key);
    if (m) m.w += e.weight;
    else merged.set(key, { a: x, b: y, w: e.weight });
  }
  const out: [number, number][][] = nodes.map(() => []);
  const inn: [number, number][][] = nodes.map(() => []);
  for (const { a, b, w } of merged.values()) {
    out[a].push([b, w]);
    inn[b].push([a, w]);
    if (!directed && a !== b) {
      out[b].push([a, w]);
      inn[a].push([b, w]);
    }
  }
  return { directed, nodes, index, out, in: inn, edgeCount: merged.size };
}

// ---- degree ---------------------------------------------------------------------------------------------------------------------------------

export interface Degrees {
  degree: number[];
  inDegree: number[];
  outDegree: number[];
  /** degree / (n − 1), as NetworkX's degree_centrality. */
  centrality: number[];
}

export function degrees(g: Graph): Degrees {
  const n = g.nodes.length;
  const outDegree = g.out.map((l) => l.length);
  const inDegree = g.in.map((l) => l.length);
  const degree = g.directed ? outDegree.map((o, i) => o + inDegree[i]) : outDegree;
  // A self loop adds 2 to an undirected node's degree, as in NetworkX.
  if (!g.directed) g.out.forEach((l, i) => l.forEach(([j]) => j === i && degree[i]++));
  return { degree, inDegree, outDegree, centrality: degree.map((d) => (n > 1 ? d / (n - 1) : 0)) };
}

// ---- shortest paths ---------------------------------------------------------------------------------------------------------------------

export interface Paths {
  distance: number[];
  /** The node before each one on a shortest path from the source; −1 for the source and for nodes it cannot reach. */
  previous: number[];
}

/** Shortest paths from one node to all others: breadth-first (every edge counts 1) or Dijkstra (the weights are distances). Unreachable nodes have distance Infinity. */
export function shortestPaths(g: Graph, source: number, weighted: boolean): Paths {
  const n = g.nodes.length;
  const distance = new Array<number>(n).fill(Infinity);
  const previous = new Array<number>(n).fill(-1);
  distance[source] = 0;
  if (!weighted) {
    const queue = [source];
    for (let q = 0; q < queue.length; q++) {
      const v = queue[q];
      for (const [w] of g.out[v]) {
        if (distance[w] === Infinity) {
          distance[w] = distance[v] + 1;
          previous[w] = v;
          queue.push(w);
        }
      }
    }
    return { distance, previous };
  }
  const done = new Array<boolean>(n).fill(false);
  for (let step = 0; step < n; step++) {
    let v = -1;
    for (let i = 0; i < n; i++) if (!done[i] && (v < 0 || distance[i] < distance[v])) v = i;
    if (v < 0 || distance[v] === Infinity) break;
    done[v] = true;
    for (const [w, weight] of g.out[v]) {
      if (weight < 0) throw new Error("A distance cannot be negative.");
      if (distance[v] + weight < distance[w]) {
        distance[w] = distance[v] + weight;
        previous[w] = v;
      }
    }
  }
  return { distance, previous };
}

/** The nodes on a shortest path from the source to a target, in order, or null when the target cannot be reached. */
export function pathTo(paths: Paths, source: number, target: number): number[] | null {
  if (paths.distance[target] === Infinity) return null;
  const path = [target];
  while (path[path.length - 1] !== source) path.push(paths.previous[path[path.length - 1]]);
  return path.reverse();
}

// ---- betweenness and closeness ---------------------------------------------------------------------------------------------------------

/** Betweenness centrality by Brandes' algorithm: how often a node lies on a shortest path between two others, normalized as NetworkX does (by (n−1)(n−2), halved again for an undirected graph that counts each pair twice). */
export function betweenness(g: Graph, weighted = false, normalized = true): number[] {
  const n = g.nodes.length;
  const result = new Array<number>(n).fill(0);
  for (let s = 0; s < n; s++) {
    const stack: number[] = [];
    const preds: number[][] = Array.from({ length: n }, () => []);
    const sigma = new Array<number>(n).fill(0);
    sigma[s] = 1;
    const dist = new Array<number>(n).fill(Infinity);
    dist[s] = 0;
    if (!weighted) {
      const queue = [s];
      for (let q = 0; q < queue.length; q++) {
        const v = queue[q];
        stack.push(v);
        for (const [w] of g.out[v]) {
          if (dist[w] === Infinity) {
            dist[w] = dist[v] + 1;
            queue.push(w);
          }
          if (dist[w] === dist[v] + 1) {
            sigma[w] += sigma[v];
            preds[w].push(v);
          }
        }
      }
    } else {
      const done = new Array<boolean>(n).fill(false);
      for (let step = 0; step < n; step++) {
        let v = -1;
        for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (v < 0 || dist[i] < dist[v])) v = i;
        if (v < 0) break;
        done[v] = true;
        stack.push(v);
        for (const [w, wt] of g.out[v]) {
          const nd = dist[v] + wt;
          if (nd < dist[w] - 1e-12) {
            dist[w] = nd;
            sigma[w] = sigma[v];
            preds[w] = [v];
          } else if (Math.abs(nd - dist[w]) <= 1e-12 && !done[w]) {
            sigma[w] += sigma[v];
            preds[w].push(v);
          }
        }
      }
    }
    const delta = new Array<number>(n).fill(0);
    while (stack.length) {
      const w = stack.pop() as number;
      for (const v of preds[w]) delta[v] += (sigma[v] / sigma[w]) * (1 + delta[w]);
      if (w !== s) result[w] += delta[w];
    }
  }
  // Normalized: 1 / ((n−1)(n−2)), for either kind of graph (an undirected pair was counted from both ends, which the factor allows for). Not normalized: an undirected graph's pairs are halved.
  const scale = normalized ? (n > 2 ? 1 / ((n - 1) * (n - 2)) : 1) : g.directed ? 1 : 0.5;
  return result.map((v) => v * scale);
}

/** Closeness centrality: (reachable − 1) / sum of distances to them, scaled by the share of the graph that can be reached (the Wasserman–Faust form NetworkX uses), by the distance TO each node for a directed graph. */
export function closeness(g: Graph, weighted = false): number[] {
  const n = g.nodes.length;
  // For a directed graph, closeness uses incoming distances: run the search on the reversed graph.
  const search: Graph = g.directed ? { ...g, out: g.in, in: g.out } : g;
  return Array.from({ length: n }, (_, v) => {
    const d = shortestPaths(search, v, weighted).distance.filter((x) => x !== Infinity);
    const reach = d.length;
    const total = d.reduce((s, x) => s + x, 0);
    return reach > 1 && total > 0 ? ((reach - 1) / total) * ((reach - 1) / (n - 1)) : 0;
  });
}

// ---- PageRank ----------------------------------------------------------------------------------------------------------------------------

/** PageRank by power iteration, with the weights as the strength of each link and the rank of nodes with no outgoing links shared equally (NetworkX's pagerank with alpha 0.85). */
export function pageRank(g: Graph, damping = 0.85, tolerance = 1e-10, maxIterations = 200): number[] {
  const n = g.nodes.length;
  if (n === 0) return [];
  const outStrength = g.out.map((l) => l.reduce((s, [, w]) => s + w, 0));
  let rank = new Array<number>(n).fill(1 / n);
  for (let it = 0; it < maxIterations; it++) {
    const dangling = rank.reduce((s, r, i) => s + (outStrength[i] === 0 ? r : 0), 0);
    const next = new Array<number>(n).fill((1 - damping) / n + (damping * dangling) / n);
    for (let i = 0; i < n; i++) {
      if (outStrength[i] === 0) continue;
      for (const [j, w] of g.out[i]) next[j] += (damping * rank[i] * w) / outStrength[i];
    }
    const change = next.reduce((s, v, i) => s + Math.abs(v - rank[i]), 0);
    rank = next;
    if (change < tolerance) break;
  }
  return rank;
}

// ---- components and communities -------------------------------------------------------------------------------------------------------------

/** Connected components (for a directed graph, ignoring the direction): the component number of each node, 0 for the largest. */
export function components(g: Graph): number[] {
  const n = g.nodes.length;
  const label = new Array<number>(n).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < n; s++) {
    if (label[s] >= 0) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [s];
    label[s] = id;
    while (stack.length) {
      const v = stack.pop() as number;
      size++;
      for (const [w] of [...g.out[v], ...g.in[v]]) if (label[w] < 0) {
        label[w] = id;
        stack.push(w);
      }
    }
    sizes.push(size);
  }
  const order = sizes.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => x[1]);
  const rank = new Map(order.map((id, r) => [id, r]));
  return label.map((l) => rank.get(l) as number);
}

/** Modularity of a partition (−0.5 to 1: how much more of the weight is inside the groups than chance would put there), for the undirected form of the graph. */
export function modularity(g: Graph, community: readonly number[], resolution = 1): number {
  const n = g.nodes.length;
  const adj = undirectedWeights(g);
  const strength = adj.map((m, i) => [...m].reduce((s, [j, w]) => s + (j === i ? 2 * w : w), 0));
  const m2 = strength.reduce((s, v) => s + v, 0);
  if (m2 === 0) return 0;
  let inside = 0;
  for (let i = 0; i < n; i++) for (const [j, w] of adj[i]) if (community[i] === community[j]) inside += i === j ? 2 * w : w;
  const total = new Map<number, number>();
  strength.forEach((s, i) => total.set(community[i], (total.get(community[i]) ?? 0) + s));
  let expected = 0;
  for (const t of total.values()) expected += (t / m2) ** 2;
  return inside / m2 - resolution * expected;
}

/** The weights between nodes with the direction ignored: an edge that exists both ways counts both weights. A self loop appears once, in its own node's map. */
function undirectedWeights(g: Graph): Map<number, number>[] {
  const adj: Map<number, number>[] = Array.from({ length: g.nodes.length }, () => new Map());
  g.out.forEach((l, i) => l.forEach(([j, w]) => adj[i].set(j, (adj[i].get(j) ?? 0) + w)));
  if (g.directed) g.in.forEach((l, i) => l.forEach(([j, w]) => adj[i].set(j, (adj[i].get(j) ?? 0) + w)));
  return adj;
}

/** Louvain community detection: nodes move to the neighbouring group that raises modularity most, then the groups become nodes, until nothing improves. Deterministic (nodes are visited in order); group 0 is the largest. */
export function louvain(g: Graph, resolution = 1): number[] {
  const n = g.nodes.length;
  let current = undirectedWeights(g);
  let membership = Array.from({ length: n }, (_, i) => i);
  for (let level = 0; level < 20; level++) {
    const size = current.length;
    const strength = current.map((m, i) => [...m].reduce((s, [j, w]) => s + (j === i ? 2 * w : w), 0));
    const m2 = strength.reduce((s, v) => s + v, 0);
    if (m2 === 0) break;
    const group = Array.from({ length: size }, (_, i) => i);
    const groupTotal = strength.slice();
    let moved = false;
    for (let improved = true; improved; ) {
      improved = false;
      for (let v = 0; v < size; v++) {
        const weightTo = new Map<number, number>();
        for (const [w, wt] of current[v]) if (w !== v) weightTo.set(group[w], (weightTo.get(group[w]) ?? 0) + wt);
        const own = group[v];
        groupTotal[own] -= strength[v];
        const gainOf = (target: number): number => (weightTo.get(target) ?? 0) - (resolution * groupTotal[target] * strength[v]) / m2;
        let best = own;
        let bestGain = gainOf(own);
        for (const target of [...weightTo.keys()].sort((a, b) => a - b)) {
          const gain = gainOf(target);
          if (gain > bestGain + 1e-12) {
            best = target;
            bestGain = gain;
          }
        }
        groupTotal[best] += strength[v];
        if (best !== own) {
          group[v] = best;
          improved = true;
          moved = true;
        }
      }
    }
    if (!moved) break;
    // Number the groups in the order they first appear, and fold the graph so each group is one node.
    const ids = new Map<number, number>();
    for (const gr of group) if (!ids.has(gr)) ids.set(gr, ids.size);
    membership = membership.map((cur) => ids.get(group[cur]) as number);
    const folded: Map<number, number>[] = Array.from({ length: ids.size }, () => new Map());
    current.forEach((m, i) => m.forEach((w, j) => {
      const a = ids.get(group[i]) as number;
      const b = ids.get(group[j]) as number;
      // Between two groups an edge is seen from both ends and each end adds it to its own side of the symmetric map. Inside a group an edge between two members is seen twice, so each visit adds half of it to the group's
      // self loop; a self loop of a member is seen once and adds all of it.
      folded[a].set(b, (folded[a].get(b) ?? 0) + (a === b ? (i === j ? w : w / 2) : w));
    }));
    current = folded;
    if (ids.size === size) break;
  }
  const counts = new Map<number, number>();
  membership.forEach((c) => counts.set(c, (counts.get(c) ?? 0) + 1));
  const order = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map((x) => x[0]);
  const rank = new Map(order.map((id, r) => [id, r]));
  return membership.map((c) => rank.get(c) as number);
}
