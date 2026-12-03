// Nothing that signs a request may reach a message, a log line or a toast. A signed link carries its signature, and its date and key id, in the query string; so a bucket address is shown
// without one, and any text that might hold an address passes through here first. (A key id alone is not a secret, but a link made from it is good until it expires.)

/** An address without its query string or fragment. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "the store";
  }
}

const URL_IN_TEXT = /https?:\/\/[^\s"'<>`]+/gi;
const SIGNING_PARAMS = /\b(?:X-Amz-(?:Signature|Credential|Security-Token|Date|Expires|SignedHeaders|Algorithm)|Signature|se|sig|sv|sp|srt|ss|spr|access_token|tempauth|resourcekey|resource_key)=[^\s&"'<>`]+/gi;
/** A signed token in the three-part form Microsoft's use (header.payload.signature), wherever it appears. */
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const AUTH_HEADER = /AWS4-HMAC-SHA256\s+Credential=[^\s,]+(?:,\s*SignedHeaders=[^\s,]+)?(?:,\s*Signature=[0-9a-f]+)?/gi;
/** A bearer token (Google's access tokens start "ya29."), wherever it appears. */
const BEARER = /\b(?:Bearer\s+[A-Za-z0-9._~+/-]+=*|ya29\.[A-Za-z0-9._~+/-]+)/g;

/** Text with every web address cut back to where it points, and any signing material left outside an address removed. For anything about to be shown, logged or raised. */
export function redactText(text: string): string {
  return text
    .replace(URL_IN_TEXT, (match) => {
      // keep trailing punctuation that belongs to the sentence, not the address
      const trimmed = match.replace(/[.,;:!?)\]]+$/, "");
      const tail = match.slice(trimmed.length);
      return redactUrl(trimmed) + tail;
    })
    .replace(AUTH_HEADER, "AWS4-HMAC-SHA256 (signature removed)")
    .replace(BEARER, "(token removed)")
    .replace(JWT, "(token removed)")
    .replace(SIGNING_PARAMS, (match) => `${match.split("=")[0]}=…`);
}
