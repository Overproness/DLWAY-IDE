export function normalizeArxiv(input: string): string {
  let id = input.trim().replace(/^arxiv:\s*/i, "");
  if (/^https?:\/\//i.test(id)) {
    const url = new URL(id); if (!["arxiv.org", "www.arxiv.org", "export.arxiv.org"].includes(url.hostname) || url.username || url.password || url.search || url.hash) throw new Error("Use an arXiv abstract/PDF URL or identifier.");
    id = url.pathname.replace(/^\/(abs|pdf)\//, "").replace(/\.pdf$/, "");
  }
  if (!/^(?:\d{4}\.\d{4,5}|[a-z][a-z.-]+\/\d{7})(?:v[1-9]\d*)?$/i.test(id)) throw new Error("Invalid modern or legacy arXiv identifier.");
  if (/^\d/.test(id)) { const month = Number(id.slice(2, 4)); if (month < 1 || month > 12) throw new Error("Invalid arXiv month."); }
  return id;
}
