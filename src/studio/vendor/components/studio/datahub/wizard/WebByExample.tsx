"use client";

// The Add-data wizard's "Web page by example" source: a page's address (or its HTML pasted in), and what a couple of rows should say, copied from the page. The layout is worked out from where those values are on the page,
// every row of the page is read with it, and the table is added as a typed Parquet file. A page that does not allow other sites to read it (CORS) can be saved or its source pasted instead.
import { useMemo, useState } from "react";
import { createEngine } from "@/lib/dataHub/engine";
import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import { ExampleError, byExampleToFrame, extractByExample, type ByExample } from "@/lib/dataHub/import/htmlByExample";
import { cn } from "@/lib/utils";
import { Callout, FieldLabel, HubButton, Panel, Spacer, hubSelectClass } from "../ui/hub";

const EXAMPLE_HINT = "Widget | 9.99\nGadget | 19.50";

/** Example rows written one to a line, the values separated by a tab or a bar. */
export function parseExampleLines(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => line.split(line.includes("\t") ? "\t" : "|").map((v) => v.trim()));
}

export function WebByExample({ onCreate }: { onCreate: (file: File) => void }) {
  const [url, setUrl] = useState("");
  const [html, setHtml] = useState("");
  const [examples, setExamples] = useState("");
  const [headers, setHeaders] = useState("");
  const [name, setName] = useState("");
  const [fetching, setFetching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const fetchPage = async () => {
    setFetching(true);
    setProblem(null);
    try {
      const response = await fetch(url.trim());
      if (!response.ok) throw new Error(`The page answered ${response.status}.`);
      setHtml(await response.text());
    } catch (err) {
      setProblem(`${err instanceof Error ? err.message : String(err)} The site may not allow other sites to read it: open the page, view its source, and paste it below.`);
    } finally {
      setFetching(false);
    }
  };

  const result = useMemo((): { found: ByExample } | { error: string } | null => {
    const rows = parseExampleLines(examples);
    if (html.trim() === "" || rows.length === 0) return null;
    try {
      const names = headers.split(",").map((h) => h.trim()).filter(Boolean);
      return { found: extractByExample(html, rows, names) };
    } catch (err) {
      return { error: err instanceof ExampleError ? err.message : `The page could not be read: ${err instanceof Error ? err.message : String(err)}` };
    }
  }, [html, examples, headers]);

  const add = async () => {
    if (!result || !("found" in result)) return;
    setAdding(true);
    setProblem(null);
    try {
      const engine = await createEngine();
      try {
        const written = await dataFrameToParquet(engine, byExampleToFrame(result.found));
        onCreate(new File([written.bytes as BlobPart], `${(name.trim() || "web-table").replace(/\.parquet$/i, "")}.parquet`, { type: "application/vnd.apache.parquet" }));
      } finally {
        await engine.close().catch(() => {});
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(false);
    }
  };

  return (
    <Panel className="flex flex-col gap-2.5 p-4">
      <div className="flex items-center gap-2">
        <FieldLabel>page address</FieldLabel>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/products" className={cn(hubSelectClass, "min-w-0 flex-1 py-1 text-xs")} />
        <HubButton variant="outline" size="sm" busy={fetching} disabled={fetching || url.trim() === ""} onClick={() => void fetchPage()}>
          Fetch
        </HubButton>
      </div>
      <textarea
        value={html}
        onChange={(e) => setHtml(e.target.value)}
        rows={4}
        spellCheck={false}
        placeholder="…or paste the page's HTML here"
        aria-label="Page HTML"
        className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary/60"
      />
      <span className="text-[11.5px] text-muted-foreground">Type two or three rows as the page shows them, one row to a line, the values separated by a bar. The rest of the page is read the same way.</span>
      <textarea
        value={examples}
        onChange={(e) => setExamples(e.target.value)}
        rows={3}
        spellCheck={false}
        placeholder={EXAMPLE_HINT}
        aria-label="Example rows"
        className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary/60"
      />
      <div className="flex flex-wrap items-center gap-2">
        <FieldLabel>column names</FieldLabel>
        <input value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder="name, price (optional)" className={cn(hubSelectClass, "w-56 py-1 text-xs")} />
        <Spacer />
        <FieldLabel>table name</FieldLabel>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="web-table" className={cn(hubSelectClass, "w-40 py-1 text-xs")} />
      </div>
      {result && "error" in result && <Callout tone="danger">{result.error}</Callout>}
      {result && "found" in result && (
        <div className="max-h-44 overflow-auto rounded-lg border border-border">
          <div className="border-b border-border bg-muted px-2 py-1 text-[11px] text-muted-foreground">{result.found.rows.length.toLocaleString()} rows found</div>
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr>
                {result.found.headers.map((h) => (
                  <th key={h} className="border-b border-border px-2 py-1 text-left font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.found.rows.slice(0, 8).map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} className="border-b border-border/50 px-2 py-0.5">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {problem && <Callout tone="danger">{problem}</Callout>}
      <HubButton variant="gradient" className="self-end" busy={adding} disabled={adding || !result || "error" in result} onClick={() => void add()}>
        Add as table
      </HubButton>
    </Panel>
  );
}
