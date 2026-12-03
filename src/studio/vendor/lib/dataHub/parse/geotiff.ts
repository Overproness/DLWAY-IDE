import { fromArrayBuffer } from "geotiff";

export interface GeoTiffMeta {
  georeferenced: boolean;
  bbox?: [number, number, number, number];
  epsgCode?: number;
}

/** Best-effort geo-metadata read for a TIFF that may or may not carry GeoTIFF tags. */
export async function readGeoTiffMeta(buffer: ArrayBuffer): Promise<GeoTiffMeta> {
  try {
    const tiff = await fromArrayBuffer(buffer);
    const image = await tiff.getImage();
    const geoKeys = image.getGeoKeys();
    if (!geoKeys) return { georeferenced: false };
    const bbox = image.getBoundingBox() as [number, number, number, number];
    const epsgCode = (geoKeys.ProjectedCSTypeGeoKey ?? geoKeys.GeographicTypeGeoKey) as number | undefined;
    return { georeferenced: true, bbox, epsgCode };
  } catch {
    return { georeferenced: false };
  }
}
