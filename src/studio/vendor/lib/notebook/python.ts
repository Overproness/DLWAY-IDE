// Python the notebook editor sends to the kernel on the person's behalf.

const MARK = "__DLWAY_FORMAT__";

const base64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

/** Formats the given cell sources with Black (or autopep8) in the kernel. In the browser Black is fetched once; in a
 *  person's own environment nothing is installed. Magics and shell lines are left as they are. */
export function formatScript(sources: string[]): string {
  return `import sys as _dlway_sys
if _dlway_sys.platform == "emscripten":
    try:
        import black
    except ImportError:
        import micropip as _dlway_pip
        await _dlway_pip.install("black")

def _dlway_format(_payload):
    import base64, json
    fmt, tool = None, None
    try:
        import black
        fmt, tool = (lambda s: black.format_str(s, mode=black.Mode())), "black"
    except Exception:
        try:
            import autopep8
            fmt, tool = autopep8.fix_code, "autopep8"
        except Exception:
            pass
    out = []
    for source in json.loads(base64.b64decode(_payload).decode("utf-8")):
        lines, kept = source.split("\\n"), {}
        for i, line in enumerate(lines):
            bare = line.lstrip()
            if bare.startswith(("%", "!")):
                kept["__dlway_magic_%d__" % i] = line
                lines[i] = line[: len(line) - len(bare)] + "pass  # __dlway_magic_%d__" % i
        done = source
        if fmt:
            try:
                done = fmt("\\n".join(lines)).rstrip("\\n")
                restored = []
                for line in done.split("\\n"):
                    restored.append(next((kept[mark] for mark in kept if mark in line), line))
                done = "\\n".join(restored)
            except Exception:
                done = source
        out.append(done)
    print("${MARK}" + json.dumps({"tool": tool, "sources": out}))

_dlway_format("${base64(JSON.stringify(sources))}")`;
}

export interface FormatReply {
  tool: string | null;
  sources: string[];
}

export function parseFormatReply(stdout: string): FormatReply | null {
  const at = stdout.indexOf(MARK);
  if (at < 0) return null;
  try {
    return JSON.parse(stdout.slice(at + MARK.length).split("\n")[0]) as FormatReply;
  } catch {
    return null;
  }
}

/** What can be tidied without a Python formatter: trailing spaces, tabs in indentation, blank lines at the end. */
export function tidy(source: string): string {
  return source
    .split("\n")
    .map((line) => line.replace(/^\t+/, (tabs) => "    ".repeat(tabs.length)).replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "");
}
