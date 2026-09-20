// Knowledge Base domain types — snake_case fields mirror the Rust wire
// format exactly (KbIndex/PageMeta/KbGraph in knowledge_base.rs).

export interface PageMeta {
    path: string;
    title: string;
    tags: string[];
    headings: string[];
    links_out: string[];
    unresolved_links: string[];
    word_count: number;
    mtime: number;
}

export interface KbIndex {
    pages: PageMeta[];
    tags: Record<string, number>;
}

export interface KbSearchHit {
    path: string;
    line: number;
    content: string;
}

export interface KbGraphEdge {
    from: string;
    to: string;
}

export interface KbGraph {
    nodes: string[];
    edges: KbGraphEdge[];
}

export type KbTemplateId = 'blank' | 'meeting-notes' | 'adr' | 'design-doc' | 'how-to';

export interface IKnowledgeBaseRepository {
    init(root: string): Promise<KbIndex>;
    index(root: string): Promise<KbIndex>;
    readPage(root: string, path: string): Promise<{ path: string; markdown: string; mtime: number }>;
    writePage(root: string, path: string, markdown: string): Promise<{ mtime: number }>;
    createPage(root: string, dir: string, title: string, body: string): Promise<{ path: string }>;
    deletePage(root: string, path: string): Promise<void>;
    renamePage(root: string, from: string, toTitle: string, updateLinks: boolean): Promise<{ path: string; rewritten: number }>;
    search(root: string, query: string): Promise<KbSearchHit[]>;
    graph(root: string): Promise<KbGraph>;
}
