// A small, dependency-free glob matcher for the Structure Manager's role-mapping rules (design
// artboard 4a: "images/**/*.jpg" -> role "image"). No third-party glob/minimatch dependency —
// the supported syntax is deliberately narrow (*, **, ?) and easy to verify directly, matching
// this session's own established preference for a small hand-written utility over a dependency
// when the actual need is this scoped (see lib/dataHub/engine/sql.ts's quoteIdent/quoteLiteral for
// the same reasoning applied to SQL identifier quoting).
//
// Supported syntax, POSIX paths only (no leading slash, "/" separators):
//   *   matches any run of characters EXCEPT "/" (one path segment)
//   **  matches any run of characters INCLUDING "/" (zero or more path segments)
//   ?   matches exactly one character except "/"
// Everything else is matched literally. No brace expansion ({a,b}), no character classes ([abc]),
// no negation — a pattern needing those is out of scope for this pass; multiple simple rules
// (one per extension, say) cover the common case without them.

const REGEXP_SPECIAL = /[.+^${}()|[\]\\]/g;

function escapeRegExpChar(ch: string): string {
  return ch.replace(REGEXP_SPECIAL, "\\$&");
}

/** Compiles a glob pattern into an anchored RegExp matching a full POSIX path. */
export function globToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i++; // consumed the second "*"
        if (pattern[i + 1] === "/") i++; // "**/" also matches zero directories, not just one-plus
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += escapeRegExpChar(ch);
    }
  }
  return new RegExp(`^${out}$`);
}

export function matchesGlob(pattern: string, path: string): boolean {
  return globToRegExp(pattern).test(path);
}
