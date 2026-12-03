// One place where a dataset read in place (a remote Parquet asset) is handed to the data engine, whatever it is read from: a Hugging Face dataset, or a cloud bucket. Every reader of such
// a dataset (the profile, Transform, pipelines) calls this and gets back a FROM-clause over its files. The key is fetched here, at the moment of reading, and is never part of the asset.
//
// What was measured in the browser (29 Nov 2026, scripts/remote-range-check.mjs) decides the routes:
// - A public bucket object, Google's download link (with the token in it when there is one) and an Azure SAS link are plain links the engine reads in byte ranges.
// - A private S3-style object is read in DuckDB's own S3 mode, which signs every ranged request itself: a link signed by us makes the engine read the whole file (upstream #2228). That
//   mode needs the secret itself, and its settings are global to the one engine the Studio shares, so the settings are set again each time such a dataset is opened, and one private S3
//   connection is read at a time.
// - The engine cannot list a bucket, so a folder is passed as its list of files, with Hive partitioning on when the paths name partitions (year=2025/…).
//
// When a linked dataset is opened its files are listed again and compared with what was linked: a different size or ETag is said, not read as if it were the same data.

import { quoteLiteral } from "./sql";
import type { EngineHandle } from "./types";
import type { RemoteParquetRef } from "../model/types";

/** Thrown when a bucket file is not what was linked. */
export class RemoteChangedError extends Error {
  readonly kind = "changed" as const;
}

/** The connection whose S3 settings the engine holds now, so they are not set again for every read of the same one. Keyed by connection and key id, never the secret. */
let activeS3: string | null = null;

/** For tests. */
export function resetRemoteStateForTests(): void {
  activeS3 = null;
}

const hivePaths = (paths: (string | undefined)[]) => paths.some((p) => !!p && /(^|\/)[^/=]+=[^/]+\//.test(p));

/** Registers every file of a remote asset and returns a FROM-clause over all of them. */
export async function registerRemote(engine: EngineHandle, remote: RemoteParquetRef, nameBase: string, options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<string> {
  if (remote.provider === "huggingface") {
    const [{ registerRemoteParquet }, { getHfToken }] = await Promise.all([import("@/lib/huggingface/remoteSource"), import("@/lib/huggingface/token")]);
    return registerRemoteParquet(engine, remote, nameBase, { token: await getHfToken(), signal: options.signal });
  }
  if (remote.files.length === 0) throw new Error("This linked dataset lists no Parquet files.");
  if (!remote.connectionId) throw new Error("This linked dataset does not name the bucket connection it is read with.");

  const [{ requestForConnection, hasRawSecret }, client, { ObjectStoreError, isS3Secret }] = await Promise.all([import("@/lib/objectStore/connections"), import("@/lib/objectStore/client"), import("@/lib/objectStore/types")]);
  const request = await requestForConnection(remote.connectionId, options);
  const { connection } = request;
  await verifyUnchanged(remote, (prefix) => client.listAll(request, prefix));

  const hive = hivePaths(remote.files.map((f) => f.path));
  const tail = `union_by_name = true${hive ? ", hive_partitioning = true" : ""}`;

  if (connection.provider === "s3" && request.secret) {
    // private S3-style objects: DuckDB's S3 mode, which signs each ranged request itself
    if (!isS3Secret(request.secret) || !hasRawSecret(request.secret)) {
      throw new ObjectStoreError(
        "auth",
        `“${connection.name}” keeps its key in a form that can only sign this page's own requests, and the data engine signs its own. To query its private files in place, enter the key again in Add data → Cloud bucket with “Allow query in place” ticked, or download the files instead.`,
      );
    }
    const secret = request.secret;
    // the engine's S3 mode only makes virtual-host addresses (bucket.host); a bucket name with dots breaks their certificate, and a store on this computer answers path style only
    const local = !!connection.endpoint && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(connection.endpoint).hostname);
    // and it only speaks https here (this build has no s3_use_ssl setting; checked in Edge on 29 Nov 2026)
    const plainHttp = !!connection.endpoint && new URL(connection.endpoint).protocol !== "https:";
    if (connection.bucket.includes(".") || connection.pathStyle || local || plainHttp) {
      throw new ObjectStoreError("other", `“${connection.name}” can only be reached with path-style addresses (${connection.bucket.includes(".") ? "its name has dots" : plainHttp ? "it is reached over plain http" : "it is a store on this computer"}), which the data engine's S3 mode cannot make. Download the files instead.`);
    }
    const endpoint = connection.endpoint?.trim() ? new URL(connection.endpoint).host : `s3.${connection.region}.amazonaws.com`;
    const marker = `${connection.id}|${secret.accessKeyId}|${connection.region}|${endpoint}`;
    if (activeS3 !== marker) {
      // the global settings (SET GLOBAL: the engine is shared by every connection of this page)
      const settings: [string, string | boolean][] = [
        ["s3_region", connection.region === "auto" ? "auto" : connection.region],
        ["s3_endpoint", endpoint],
        ["s3_access_key_id", secret.accessKeyId],
        ["s3_secret_access_key", secret.secretAccessKey!],
        ["s3_session_token", secret.sessionToken ?? ""],
      ];
      for (const [name, value] of settings) await engine.query(`SET GLOBAL ${name} = ${typeof value === "boolean" ? String(value) : quoteLiteral(value)}`);
      activeS3 = marker;
    }
    const paths = remote.files.map((f) => `s3://${connection.bucket}/${f.objectKey ?? ""}`);
    return `read_parquet([${paths.map(quoteLiteral).join(", ")}], ${tail})`;
  }

  // a plain link for each file: a public object, Google's download link, an Azure SAS link
  const names: string[] = [];
  for (let i = 0; i < remote.files.length; i++) {
    const file = remote.files[i];
    if (!file.objectKey) throw new Error("A file of this linked dataset has no key in the bucket.");
    const link = await client.objectLink(request, file.objectKey);
    // the registered name keeps the file's folders, so Hive partition columns come from them as they would from the bucket
    const name = hive && file.path ? `${nameBase}/${file.path}` : `${nameBase}-${i}.parquet`;
    await engine.registerFileURL(name, link);
    names.push(name);
  }
  return `read_parquet([${names.map(quoteLiteral).join(", ")}], ${tail})`;
}

/**
 * Lists the linked files again and compares size and ETag with what was linked. A file that is gone or different stops the read with a sentence that says so: a query must not mix
 * what was linked with something else under the same name.
 */
export async function verifyUnchanged(remote: RemoteParquetRef, listAll: (prefix: string) => Promise<{ objects: { key: string; size: number; etag: string | null }[] }>): Promise<void> {
  const keys = remote.files.map((f) => f.objectKey ?? "");
  const folder = commonPrefix(keys);
  const listed = new Map((await listAll(folder)).objects.map((o) => [o.key, o]));
  const gone: string[] = [];
  const changed: string[] = [];
  for (const file of remote.files) {
    const now = listed.get(file.objectKey ?? "");
    if (!now) gone.push(file.objectKey ?? "?");
    else if (now.size !== file.size || (file.etag && now.etag && now.etag !== file.etag)) changed.push(file.objectKey ?? "?");
  }
  if (gone.length || changed.length) {
    const what = [changed.length && `${changed.length} changed (${changed.slice(0, 3).join(", ")}${changed.length > 3 ? "…" : ""})`, gone.length && `${gone.length} gone (${gone.slice(0, 3).join(", ")}${gone.length > 3 ? "…" : ""})`].filter(Boolean).join(", ");
    throw new RemoteChangedError(`The bucket has changed since this dataset was linked: ${what}. Check for updates on the dataset to link the files as they are now.`);
  }
}

/** The deepest folder holding every key ("" when none is shared). */
function commonPrefix(keys: string[]): string {
  if (keys.length === 0) return "";
  const parts = keys.map((k) => k.split("/").slice(0, -1));
  let depth = 0;
  while (depth < parts[0].length && parts.every((p) => p[depth] === parts[0][depth])) depth++;
  return parts[0].slice(0, depth).map((p) => `${p}/`).join("");
}
