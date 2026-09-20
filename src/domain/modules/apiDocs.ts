// API Docs domain types — mirror the Rust wire format (api_docs.rs) exactly.

export interface SpecCandidate {
    path: string;
    version: string;
    title: string;
}

export interface ApiInfo {
    title: string;
    version: string;
    description?: string | null;
}

export interface ApiTag {
    name: string;
    description?: string | null;
}

export interface ApiParam {
    name: string;
    location: string;
    required: boolean;
    schema_type?: string | null;
}

export interface ApiResponse {
    status: string;
    description: string;
}

export interface ApiOperation {
    id: string;
    method: string;
    path: string;
    tag: string;
    operation_id?: string | null;
    summary?: string | null;
    deprecated: boolean;
    parameters: ApiParam[];
    has_request_body: boolean;
    responses: ApiResponse[];
    line: number;
}

export type SchemaNode =
    | { kind: 'object'; properties: Array<[string, SchemaNode]>; required: string[] }
    | { kind: 'array'; items: SchemaNode }
    | { kind: 'primitive'; type_name: string; format?: string | null }
    | { kind: 'ref'; name: string; cyclic: boolean }
    | { kind: 'one_of'; variants: SchemaNode[] }
    | { kind: 'unknown' };

export interface LintProblem {
    rule: string;
    severity: 'error' | 'warning' | 'info';
    message: string;
    line?: number | null;
}

export interface OpenApiModel {
    version: string;
    info: ApiInfo;
    servers: string[];
    tags: ApiTag[];
    operations: ApiOperation[];
    schemas: Record<string, SchemaNode>;
    problems: LintProblem[];
}

export interface TryRequestPayload {
    method: string;
    url: string;
    headers: Array<[string, string]>;
    body?: string;
    timeout_ms?: number;
    allow_invalid_certs: boolean;
}

export interface TryResponsePayload {
    status: number;
    headers: Array<[string, string]>;
    body_text?: string | null;
    body_base64?: string | null;
    elapsed_ms: number;
    size: number;
    truncated: boolean;
}

export interface IApiDocsRepository {
    detect(root: string): Promise<SpecCandidate[]>;
    parseFile(root: string, path: string): Promise<OpenApiModel>;
    parseText(text: string): Promise<OpenApiModel>;
    readText(root: string, path: string): Promise<string>;
    save(root: string, path: string, text: string): Promise<{ mtime: number }>;
    tryRequest(req: TryRequestPayload): Promise<TryResponsePayload>;
    writeExport(path: string, html: string): Promise<void>;
}
