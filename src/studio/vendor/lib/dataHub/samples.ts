// First-run samples for DataHub's empty state (design artboard 16b — "samples showcase one
// feature each"). Iris is bundled locally; Titanic is downloaded from the seaborn-data
// repository when clicked (proxy.ts's CSP already allows https: in connect-src). The COCO and
// retail samples are generated locally and named as synthetic: small canvas-drawn shape images
// with a genuine COCO annotations.json, and a deterministic customers/products/orders CSV trio.

import type { FolderIngestFile } from "@/lib/dataHub/ingestFolderDataset";

export type SampleId = "iris" | "titanic" | "coco-shapes" | "retail";

export interface SampleDefinition {
  id: SampleId;
  tag: string;
  tone: "accent" | "magenta";
  name: string;
  description: string;
}

export const SAMPLES: SampleDefinition[] = [
  { id: "iris", tag: "tabular · 150 rows", tone: "accent", name: "Iris", description: "the tiny classic, preview instantly, profile when ready" },
  { id: "titanic", tag: "tabular · messy", tone: "accent", name: "Titanic", description: "missing values to fix in Transform" },
  {
    id: "coco-shapes",
    tag: "images + labels",
    tone: "magenta",
    name: "COCO sample",
    description: "synthetic shapes with COCO annotations, try the structure manager",
  },
  {
    id: "retail",
    tag: "multi-CSV",
    tone: "magenta",
    name: "Retail dump",
    description: "synthetic orders, customers and products, relational modelling + measures",
  },
];

const SEABORN_DATA = "https://raw.githubusercontent.com/mwaskom/seaborn-data/master";

export async function fetchPublicSampleCsv(id: "iris" | "titanic"): Promise<File> {
  const res = await fetch(id === "iris" ? "/samples/iris.csv" : `${SEABORN_DATA}/${id}.csv`);
  if (!res.ok) throw new Error(`Couldn't download the ${id} sample (HTTP ${res.status}).`);
  return new File([await res.blob()], `${id}.csv`, { type: "text/csv" });
}

/** Small deterministic PRNG so the synthetic samples are identical on every run. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toCsv(header: string[], rows: (string | number)[][]): string {
  return `${[header.join(","), ...rows.map((r) => r.join(","))].join("\n")}\n`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildRetailSample(): File[] {
  const rand = mulberry32(2026);
  const pick = <T,>(items: T[]): T => items[Math.floor(rand() * items.length)];
  const day = (offset: number) => new Date(Date.UTC(2025, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);

  const regions = ["North", "South", "East", "West"];
  const categories = ["Books", "Electronics", "Home", "Garden", "Toys"];
  const customers = Array.from({ length: 60 }, (_, i) => ({
    id: i + 1,
    name: `Customer ${String(i + 1).padStart(3, "0")}`,
    region: pick(regions),
    joinedAt: day(Math.floor(rand() * 365)),
  }));
  const products = Array.from({ length: 24 }, (_, i) => ({
    id: 101 + i,
    category: pick(categories),
    price: round2(4 + rand() * 196),
  }));
  const orders = Array.from({ length: 480 }, (_, i) => {
    const customer = pick(customers);
    const product = pick(products);
    const qty = 1 + Math.floor(rand() * 4);
    return [5001 + i, customer.id, product.id, qty, round2(qty * product.price), day(365 + Math.floor(rand() * 240))];
  });

  return [
    new File([toCsv(["customer_id", "name", "region", "joined_at"], customers.map((c) => [c.id, c.name, c.region, c.joinedAt]))], "customers.csv", {
      type: "text/csv",
    }),
    new File([toCsv(["product_id", "category", "price"], products.map((p) => [p.id, p.category, p.price]))], "products.csv", { type: "text/csv" }),
    new File([toCsv(["order_id", "customer_id", "product_id", "qty", "amount", "ordered_at"], orders)], "orders.csv", { type: "text/csv" }),
  ];
}

type Canvas2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function createCanvas(width: number, height: number): { ctx: Canvas2D; toBlob: () => Promise<Blob> } {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    return { ctx: canvas.getContext("2d")!, toBlob: () => canvas.convertToBlob({ type: "image/png" }) };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return {
    ctx: canvas.getContext("2d")!,
    toBlob: () => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas export failed"))), "image/png")),
  };
}

/** 24 PNGs (18 train / 6 val) of circles, squares and triangles, plus a COCO annotations.json whose
 *  bboxes are the exact shapes drawn — a small but genuinely valid COCO dataset. */
export async function buildCocoShapesSample(): Promise<{ datasetName: string; files: FolderIngestFile[] }> {
  const rand = mulberry32(80);
  const width = 160;
  const height = 120;
  const categories = [
    { id: 1, name: "circle" },
    { id: 2, name: "square" },
    { id: 3, name: "triangle" },
  ];
  const colors = ["#8b7bff", "#e07bf0", "#5fd3b1", "#f2c15b", "#6fb6ff"];
  const images: { id: number; file_name: string; width: number; height: number }[] = [];
  const annotations: { id: number; image_id: number; category_id: number; bbox: number[]; area: number; iscrowd: 0 }[] = [];
  const files: FolderIngestFile[] = [];

  for (let i = 0; i < 24; i++) {
    const split = i < 18 ? "train" : "val";
    const fileName = `shape_${String(i).padStart(3, "0")}.png`;
    const { ctx, toBlob } = createCanvas(width, height);
    ctx.fillStyle = "#15131f";
    ctx.fillRect(0, 0, width, height);

    const shapeCount = 1 + Math.floor(rand() * 3);
    for (let k = 0; k < shapeCount; k++) {
      const size = 22 + rand() * 26;
      const x = rand() * (width - size);
      const y = rand() * (height - size);
      const category = categories[Math.floor(rand() * categories.length)];
      ctx.fillStyle = colors[Math.floor(rand() * colors.length)];
      ctx.beginPath();
      let area: number;
      if (category.name === "circle") {
        ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
        area = Math.PI * (size / 2) ** 2;
      } else if (category.name === "square") {
        ctx.rect(x, y, size, size);
        area = size * size;
      } else {
        ctx.moveTo(x + size / 2, y);
        ctx.lineTo(x + size, y + size);
        ctx.lineTo(x, y + size);
        ctx.closePath();
        area = (size * size) / 2;
      }
      ctx.fill();
      annotations.push({ id: annotations.length + 1, image_id: i + 1, category_id: category.id, bbox: [round2(x), round2(y), round2(size), round2(size)], area: round2(area), iscrowd: 0 });
    }

    files.push({ file: new File([await toBlob()], fileName, { type: "image/png" }), relativePath: `coco-shapes/images/${split}/${fileName}` });
    images.push({ id: i + 1, file_name: fileName, width, height });
  }

  const json = JSON.stringify({ info: { description: "Synthetic shapes: DLWAY sample dataset" }, images, annotations, categories }, null, 2);
  files.push({ file: new File([json], "annotations.json", { type: "application/json" }), relativePath: "coco-shapes/annotations.json" });
  return { datasetName: "coco-shapes", files };
}
