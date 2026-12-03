import { XMLParser } from "fast-xml-parser";
import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

function toRows(records: Record<string, DataHubCell>[], headers: string[]): ParsedTable {
  return { headers, rows: records.map((r) => headers.map((h) => r[h] ?? "")) };
}

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

interface CocoImage {
  id: number;
  file_name?: string;
  width?: number;
  height?: number;
}
interface CocoAnnotation {
  id: number;
  image_id: number;
  category_id: number;
  bbox?: number[];
  segmentation?: unknown;
  area?: number;
  iscrowd?: number;
}
interface CocoCategory {
  id: number;
  name: string;
}
interface CocoDoc {
  images?: CocoImage[];
  annotations?: CocoAnnotation[];
  categories?: CocoCategory[];
}

/** One row per annotation, joined against the images/categories tables by id. */
export function parseCoco(text: string): ParsedTable {
  const doc = JSON.parse(text) as CocoDoc;
  const imagesById = new Map((doc.images ?? []).map((im) => [im.id, im]));
  const categoriesById = new Map((doc.categories ?? []).map((c) => [c.id, c.name]));
  const headers = [
    "annotation_id",
    "image_id",
    "file_name",
    "width",
    "height",
    "category",
    "bbox",
    "area",
    "iscrowd",
    "segmentation",
  ];
  const records = (doc.annotations ?? []).map((ann): Record<string, DataHubCell> => {
    const image = imagesById.get(ann.image_id);
    return {
      annotation_id: ann.id,
      image_id: ann.image_id,
      file_name: image?.file_name ?? "",
      width: image?.width ?? "",
      height: image?.height ?? "",
      category: categoriesById.get(ann.category_id) ?? String(ann.category_id),
      bbox: JSON.stringify(ann.bbox ?? []),
      area: ann.area ?? "",
      iscrowd: ann.iscrowd ?? "",
      segmentation: ann.segmentation ? JSON.stringify(ann.segmentation) : "",
    };
  });
  return toRows(records, headers);
}

interface VocObject {
  name?: string;
  bndbox?: { xmin?: number; ymin?: number; xmax?: number; ymax?: number };
  difficult?: number;
  truncated?: number;
}
interface VocDoc {
  annotation?: {
    filename?: string;
    size?: { width?: number; height?: number; depth?: number };
    object?: VocObject | VocObject[];
  };
}

/** Pascal VOC: one XML file per image, one row per labeled object in that image. */
export function parseVocXml(xml: string, fileName: string): ParsedTable {
  const parser = new XMLParser({ ignoreAttributes: false });
  const doc = parser.parse(xml) as VocDoc;
  const annotation = doc.annotation;
  const headers = ["file_name", "width", "height", "category", "xmin", "ymin", "xmax", "ymax", "difficult"];
  const records = toArray(annotation?.object).map(
    (obj): Record<string, DataHubCell> => ({
      file_name: annotation?.filename ?? fileName,
      width: annotation?.size?.width ?? "",
      height: annotation?.size?.height ?? "",
      category: obj.name ?? "",
      xmin: obj.bndbox?.xmin ?? "",
      ymin: obj.bndbox?.ymin ?? "",
      xmax: obj.bndbox?.xmax ?? "",
      ymax: obj.bndbox?.ymax ?? "",
      difficult: obj.difficult ?? "",
    }),
  );
  return toRows(records, headers);
}

/**
 * YOLO label file: one row per line, `class x_center y_center width height` (all
 * normalized 0-1). Class names and image dimensions live in separate files (classes.txt,
 * the image itself) that aren't necessarily co-imported, so this reports raw class ids.
 */
export function parseYoloLabels(text: string, fileName: string): ParsedTable {
  const headers = ["file_name", "class_id", "x_center", "y_center", "width", "height"];
  const records = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line): Record<string, DataHubCell> | null => {
      const parts = line.trim().split(/\s+/).map(Number);
      if (parts.length < 5 || parts.some((n) => Number.isNaN(n))) return null;
      const [classId, x, y, w, h] = parts;
      return { file_name: fileName, class_id: classId, x_center: x, y_center: y, width: w, height: h };
    })
    .filter((r): r is Record<string, DataHubCell> => r !== null);
  return toRows(records, headers);
}

interface LabelMeShape {
  label?: string;
  shape_type?: string;
  points?: number[][];
}
interface LabelMeDoc {
  imagePath?: string;
  imageWidth?: number;
  imageHeight?: number;
  shapes?: LabelMeShape[];
}

/** LabelMe: one JSON file per image, one row per annotated shape/polygon. */
export function parseLabelMe(text: string, fileName: string): ParsedTable {
  const doc = JSON.parse(text) as LabelMeDoc;
  const headers = ["file_name", "width", "height", "label", "shape_type", "points"];
  const records = (doc.shapes ?? []).map(
    (shape): Record<string, DataHubCell> => ({
      file_name: doc.imagePath ?? fileName,
      width: doc.imageWidth ?? "",
      height: doc.imageHeight ?? "",
      label: shape.label ?? "",
      shape_type: shape.shape_type ?? "",
      points: JSON.stringify(shape.points ?? []),
    }),
  );
  return toRows(records, headers);
}
