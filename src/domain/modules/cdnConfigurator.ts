// CDN Configurator domain types — mirror cdn_configurator.rs's wire format.

export interface CacheRule {
    pattern: string;
    visibility: 'public' | 'private';
    no_store: boolean;
    no_cache: boolean;
    max_age?: number | null;
    s_maxage?: number | null;
    immutable: boolean;
    stale_while_revalidate?: number | null;
    vary?: string[] | null;
}

export interface CachePolicy {
    rules: CacheRule[];
}

export type CdnTarget = 'cloudflare' | 'fastly' | 'netlify' | 'vercel' | 'headers';

export interface GeneratedFile {
    target: CdnTarget;
    path: string;
    content: string;
    language: string;
}

export interface HeaderLint {
    rule: string;
    severity: 'warning' | 'info';
    message: string;
    line?: number | null;
}

export interface ParsedExisting {
    rules: CacheRule[];
    lint: HeaderLint[];
}

export interface LiveCheckResult {
    url: string;
    status: number;
    headers: Array<[string, string]>;
    cache_state?: string | null;
}

export interface ICdnConfiguratorRepository {
    policyGet(root: string): Promise<CachePolicy>;
    policySave(root: string, policy: CachePolicy): Promise<void>;
    writeFiles(root: string, files: GeneratedFile[]): Promise<string[]>;
    parseExisting(root: string, path: string): Promise<ParsedExisting>;
    liveCheck(url: string): Promise<LiveCheckResult>;
}
