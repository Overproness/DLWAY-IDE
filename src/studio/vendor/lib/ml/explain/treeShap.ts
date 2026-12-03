// Exact SHAP values for the decision trees and forests the classical scripts build (lib/ml/classical/): the path-dependent Tree SHAP algorithm
// (Lundberg, Erion & Lee, "Consistent individualized feature attribution for tree ensembles"), extended from two children to any number, since a
// categorical split here has one child per category. It works from the saved trees alone: the number of training rows at every node (`samples`) says
// how likely a row is to go each way, and the rows themselves are not needed.
//
// What it explains is the value a leaf gives: the share of the explained class at that leaf for a classifier, the mean for a regression forest. Where
// the tree sends a row down a branch (its value for the split feature, or the largest branch for a missing or unseen one) is exactly what the scoring
// code does, so the values add up to the tree's own prediction: base value + the sum of a row's values = what the model gives that row.
//
// The definition it computes is the one with the conditional expectation read off the tree: with a feature "unknown", a row goes every way, weighted by
// how many training rows went each way. A test compares it with that definition worked out by brute force over every subset of features.

import type { EncodedCell, TreeNode } from "../classical/types";

/** How a node's value is read: for a classifier, the share of one class; for a regression forest, the number. */
export type LeafValue = (leaf: TreeNode) => number;

/** The share of `positive` among the training rows that reached a leaf (0 for a leaf with none). */
export function classShare(positive: string): LeafValue {
  return (leaf) => {
    const counts = leaf.classCounts;
    if (!counts) return String(leaf.prediction) === positive ? 1 : 0;
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return total === 0 ? 0 : (counts[positive] ?? 0) / total;
  };
}

/** A regression leaf's number. */
export const leafNumber: LeafValue = (leaf) => Number(leaf.prediction);

function childrenOf(node: TreeNode): TreeNode[] {
  return Object.values(node.children ?? {});
}

function largestChild(node: TreeNode): TreeNode {
  let best: TreeNode | null = null;
  let bestSize = -1;
  for (const c of childrenOf(node)) {
    if (c.samples > bestSize) {
      bestSize = c.samples;
      best = c;
    }
  }
  return best as TreeNode;
}

/** The child a row goes to at a split: by its value, or the largest branch for a missing value or a category the tree never saw. */
export function hotChild(node: TreeNode, row: readonly EncodedCell[]): TreeNode {
  const children = node.children as Record<string, TreeNode>;
  const v = row[node.featureIdx as number];
  if (v === null || v === undefined) return largestChild(node);
  if (node.type === "numeric") return (v as number) <= (node.threshold as number) ? children.le : children.gt;
  return children[v as string] || largestChild(node);
}

/** The cover of a split: the training rows that went down any branch (rows with the feature missing are in none). */
function coverOf(node: TreeNode): number {
  return childrenOf(node).reduce((s, c) => s + c.samples, 0);
}

/** The average value of the tree over its training rows: what it predicts when nothing is known about a row. */
export function expectedValue(node: TreeNode, value: LeafValue): number {
  if (node.leaf) return value(node);
  const cover = coverOf(node);
  if (cover === 0) return 0;
  return childrenOf(node).reduce((s, c) => s + (c.samples / cover) * expectedValue(c, value), 0);
}

/** What the tree gives a row. */
export function treeValue(node: TreeNode, row: readonly EncodedCell[], value: LeafValue): number {
  let at = node;
  while (!at.leaf) at = hotChild(at, row);
  return value(at);
}

interface PathElement {
  feature: number;
  zero: number;
  one: number;
  weight: number;
}

function extendPath(path: PathElement[], depth: number, zero: number, one: number, feature: number): void {
  path[depth] = { feature, zero, one, weight: depth === 0 ? 1 : 0 };
  for (let i = depth - 1; i >= 0; i--) {
    path[i + 1].weight += (one * path[i].weight * (i + 1)) / (depth + 1);
    path[i].weight = (zero * path[i].weight * (depth - i)) / (depth + 1);
  }
}

function unwindPath(path: PathElement[], depth: number, index: number): void {
  const one = path[index].one;
  const zero = path[index].zero;
  let nextOne = path[depth].weight;
  for (let i = depth - 1; i >= 0; i--) {
    if (one !== 0) {
      const tmp = path[i].weight;
      path[i].weight = (nextOne * (depth + 1)) / ((i + 1) * one);
      nextOne = tmp - (path[i].weight * zero * (depth - i)) / (depth + 1);
    } else {
      path[i].weight = (path[i].weight * (depth + 1)) / (zero * (depth - i));
    }
  }
  for (let i = index; i < depth; i++) {
    path[i].feature = path[i + 1].feature;
    path[i].zero = path[i + 1].zero;
    path[i].one = path[i + 1].one;
  }
}

function unwoundPathSum(path: PathElement[], depth: number, index: number): number {
  const one = path[index].one;
  const zero = path[index].zero;
  let nextOne = path[depth].weight;
  let total = 0;
  for (let i = depth - 1; i >= 0; i--) {
    if (one !== 0) {
      const tmp = (nextOne * (depth + 1)) / ((i + 1) * one);
      total += tmp;
      nextOne = path[i].weight - tmp * zero * ((depth - i) / (depth + 1));
    } else if (zero !== 0) {
      total += path[i].weight / zero / ((depth - i) / (depth + 1));
    }
  }
  return total;
}

/** The SHAP values of one row for one tree: one number per feature, adding up to treeValue(row) - expectedValue. */
export function treeShapValues(tree: TreeNode, row: readonly EncodedCell[], featureCount: number, value: LeafValue): number[] {
  const phi = new Array<number>(featureCount).fill(0);

  const recurse = (node: TreeNode, parentPath: PathElement[], depth: number, zero: number, one: number, feature: number): void => {
    const path = parentPath.map((e) => ({ ...e }));
    extendPath(path, depth, zero, one, feature);
    if (node.leaf) {
      const leafValue = value(node);
      for (let i = 1; i <= depth; i++) {
        const w = unwoundPathSum(path, depth, i);
        phi[path[i].feature] += w * (path[i].one - path[i].zero) * leafValue;
      }
      return;
    }
    const split = node.featureIdx as number;
    const hot = hotChild(node, row);
    const cover = coverOf(node);
    let incomingZero = 1;
    let incomingOne = 1;
    let nextDepth = depth;
    // A feature already on the path (a numeric column split again deeper down) is taken off and added back once, with the fractions combined.
    let seen = -1;
    for (let k = 0; k <= depth; k++) {
      if (path[k].feature === split) {
        seen = k;
        break;
      }
    }
    if (seen !== -1) {
      incomingZero = path[seen].zero;
      incomingOne = path[seen].one;
      unwindPath(path, depth, seen);
      nextDepth = depth - 1;
    }
    if (cover === 0) return;
    for (const child of childrenOf(node)) {
      recurse(child, path, nextDepth + 1, (incomingZero * child.samples) / cover, child === hot ? incomingOne : 0, split);
    }
  };

  recurse(tree, [], 0, 1, 1, -1);
  return phi;
}

/** SHAP values for a forest (or one tree): the average over its trees, and the base value to add them to. */
export function forestShap(trees: readonly TreeNode[], rows: readonly (readonly EncodedCell[])[], featureCount: number, value: LeafValue): { base: number; values: number[][]; predictions: number[] } {
  const base = trees.reduce((s, t) => s + expectedValue(t, value), 0) / trees.length;
  const values: number[][] = [];
  const predictions: number[] = [];
  for (const row of rows) {
    const phi = new Array<number>(featureCount).fill(0);
    let prediction = 0;
    for (const tree of trees) {
      treeShapValues(tree, row, featureCount, value).forEach((v, j) => (phi[j] += v / trees.length));
      prediction += treeValue(tree, row, value) / trees.length;
    }
    values.push(phi);
    predictions.push(prediction);
  }
  return { base, values, predictions };
}
