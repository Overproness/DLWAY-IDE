// What a drive's download answers need before the download manager (lib/net/downloads) can use them.
//
//  - A browser only lets a page read the response headers a server names. Google's and Microsoft's file hosts may not name `Content-Range`, and without it a partial answer cannot be
//    placed. Whether they do is not documented, so a 206 that arrives without a readable one is given one worked out from what was asked and how many bytes came.
//  - `If-Range` is not a header a browser sends without asking the server first, and a signed address may refuse that preflight. The manager's check of the ETag, the file's checksum and
//    the before-and-after revision check cover what it was for.

export interface ByteRange {
  from: number;
  to: number;
}

export function requestedRange(headers: Headers): ByteRange | null {
  const match = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range") ?? "");
  return match ? { from: Number(match[1]), to: Number(match[2]) } : null;
}

/** The request's headers as they should be sent: `If-Range` taken out. */
export function plainHeaders(init: RequestInit | undefined): Headers {
  const headers = new Headers(init?.headers);
  headers.delete("if-range");
  return headers;
}

/** A 206 with no readable `Content-Range` is given one. `total` is the file's size as the drive described it (0 when unknown). */
export function withContentRange(response: Response, range: ByteRange | null, total: number): Response {
  if (response.status !== 206 || !range || response.headers.get("content-range")) return response;
  const length = Number(response.headers.get("content-length"));
  let to: number | null = null;
  if (Number.isFinite(length) && length > 0) to = range.from + length - 1;
  else if (total > 0) to = Math.min(range.to, total - 1);
  if (to === null) return response;
  const headers = new Headers(response.headers);
  headers.set("content-range", `bytes ${range.from}-${to}/${total > 0 ? total : "*"}`);
  return new Response(response.body, { status: 206, headers });
}
