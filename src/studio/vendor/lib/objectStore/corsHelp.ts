// What a bucket has to say so that this site may read it, ready to paste, and the way out for a person who cannot change the bucket. A browser may read another site's answer only if that
// site allows it (CORS), and there is no way around that from inside a page, so the connection step explains it instead of failing with "failed to fetch".

export type CorsTarget = "s3" | "gcs" | "azure";

export interface CorsHelp {
  target: CorsTarget;
  /** Where to put it, in a sentence. */
  where: string;
  /** The rule as the provider's own page takes it. */
  rule: string;
  /** The file the command reads, when it differs from `rule` (the AWS CLI wants the rules inside a `CORSRules` list). */
  file?: string;
  /** What to name the file. */
  fileName?: string;
  /** The one command that applies it. */
  command: string;
  notes: string[];
}

export interface CorsHelpInput {
  target: CorsTarget;
  /** This site's address (`window.location.origin`), so the rule is right on localhost and on a self-hosted copy too. */
  origin: string;
  bucket?: string;
  /** Azure: the storage account, which is where the rule is kept. */
  account?: string;
  /** Add PUT, POST and DELETE: only for a connection a pipeline may write to. Reading needs GET and HEAD. */
  write?: boolean;
}

const EXPOSED = ["ETag", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "x-amz-version-id"];
/** What a write leaves on the object (lib/objectStore/writeRecord.ts): readable, a later run can tell its own file from someone else's even on another device. */
const WRITE_METADATA = ["dlway-write", "dlway-step", "dlway-sha256", "dlway-run"];

export function corsHelp(input: CorsHelpInput): CorsHelp {
  const methods = input.write ? ["GET", "HEAD", "PUT", "POST", "DELETE"] : ["GET", "HEAD"];
  const bucket = input.bucket || "BUCKET";
  const origin = input.origin || "https://your-dlway-address";

  if (input.target === "gcs") {
    // a signed link needs no request header; a connection that writes signs with headers, and a preflight has to allow them
    const headers = ["Content-Type", ...EXPOSED.filter((h) => !h.startsWith("x-amz")), ...(input.write ? ["Authorization", "x-amz-content-sha256", "x-amz-date", "x-amz-security-token", ...WRITE_METADATA.map((m) => `x-goog-meta-${m}`)] : [])];
    const rule = JSON.stringify([{ origin: [origin], method: methods, responseHeader: headers, maxAgeSeconds: 3600 }], null, 2);
    return {
      target: "gcs",
      where: "Save it as cors.json and apply it to the bucket with gcloud (Google's console has no page for it).",
      rule,
      fileName: "cors.json",
      command: `gcloud storage buckets update gs://${bucket} --cors-file=cors.json`,
      notes: ["Google's JSON interface needs none of this, but it cannot take an HMAC key. A key made for the S3-compatible interface needs this rule."],
    };
  }

  if (input.target === "azure") {
    const account = input.account || "ACCOUNT";
    return {
      target: "azure",
      where: "Azure keeps this on the storage account's Blob service (Resource sharing (CORS) in the portal), not on a container. At most five rules per account.",
      rule: [`Allowed origins: ${origin}`, `Allowed methods: ${methods.join(", ")}`, "Allowed headers: *", "Exposed headers: *", "Max age: 3600"].join("\n"),
      command: `az storage cors add --services b --methods ${methods.join(" ")} --origins ${origin} --allowed-headers "*" --exposed-headers "*" --max-age 3600 --account-name ${account}`,
      notes: ["CORS is off by default on a storage account. It controls what a browser may read; it does not grant access: the SAS link still does that."],
    };
  }

  const rules = [{ AllowedOrigins: [origin], AllowedMethods: methods, AllowedHeaders: ["*"], ExposeHeaders: input.write ? [...EXPOSED, ...WRITE_METADATA.map((m) => `x-amz-meta-${m}`)] : EXPOSED, MaxAgeSeconds: 3600 }];
  return {
    target: "s3",
    where: "Amazon S3: the bucket's Permissions tab → Cross-origin resource sharing (CORS). Cloudflare R2: the bucket's Settings → CORS policy. MinIO, Backblaze B2, Wasabi and Spaces have the same setting under their own names.",
    rule: JSON.stringify(rules, null, 2),
    file: JSON.stringify({ CORSRules: rules }, null, 2),
    fileName: "cors.json",
    command: `aws s3api put-bucket-cors --bucket ${bucket} --cors-configuration file://cors.json`,
    notes: input.write ? [] : ["Read-only on purpose: GET and HEAD. Turning writing on for a connection adds PUT, POST and DELETE."],
  };
}

export interface DownloadCommandInput {
  target: CorsTarget;
  bucket: string;
  /** A folder of the bucket, no leading slash. */
  prefix?: string;
  /** A non-AWS S3-compatible store's address. */
  endpoint?: string;
  account?: string;
}

/** The way out for a person who cannot change the bucket's CORS rule: fetch the files with the provider's own tool, then drop the folder into DLWAY. Costs no privacy. */
export function downloadCommand(input: DownloadCommandInput): string {
  const folder = (input.prefix ?? "").replace(/^\/+/, "");
  if (input.target === "gcs") return `gcloud storage cp --recursive gs://${input.bucket}/${folder} ./data`;
  if (input.target === "azure") return `az storage blob download-batch --account-name ${input.account || "ACCOUNT"} --source ${input.bucket}${folder ? ` --pattern "${folder}*"` : ""} --destination ./data`;
  return `aws s3 sync s3://${input.bucket}/${folder} ./data${input.endpoint ? ` --endpoint-url ${input.endpoint}` : ""}`;
}
