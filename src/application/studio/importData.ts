// Data into the Studio from the IDE (docs/native-port/16 step 2): "Open in Data Hub" on a file in the Explorer, and
// "DLWAY: Import Data…" with the system's file dialog. Both hand the files to the Data Hub's own import.
import { open } from '@tauri-apps/plugin-dialog';
import { openInDataHub } from './openInDataHub';

/** Files the Data Hub can import (its "Add data" list). */
export const DATA_FILE = /\.(csv|tsv|txt|parquet|arrow|feather|ipc|json|jsonl|ndjson|xlsx|xls|xlsm|ods|avro|sqlite|db|npy|npz|safetensors|h5|hdf5|nc|sav|xml|geojson|topojson|kml|kmz|shp|gpx|png|jpe?g|gif|webp|bmp|tiff?|pdf|docx|zip|tar|gz|7z)$/i;

export const isDataFile = (name: string) => DATA_FILE.test(name);

export async function importDataWithDialog(): Promise<boolean> {
    const picked = await open({ title: 'Import data into the Data Hub', multiple: true, directory: false });
    const paths = Array.isArray(picked) ? picked : typeof picked === 'string' ? [picked] : [];
    if (paths.length === 0) return false;
    await openInDataHub(paths);
    return true;
}
