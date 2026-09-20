// Code Docs Generator domain types — mirror code_docs.rs's wire format.

export type RunnerId = 'typedoc' | 'jsdoc' | 'sphinx' | 'rustdoc';

export interface RunnerStatus {
    id: string;
    applicable: boolean;
    tool_available: boolean;
    tool_version?: string | null;
    config_path?: string | null;
    output_dir?: string | null;
    install_hint?: string | null;
}

export interface ScaffoldFile {
    path: string;
    content: string;
}

export interface DirCoverage {
    dir: string;
    total: number;
    documented: number;
}

export interface FileCoverage {
    path: string;
    total: number;
    documented: number;
}

export interface DocCoverage {
    language: string;
    total: number;
    documented: number;
    by_dir: DirCoverage[];
    worst_files: FileCoverage[];
}

export interface ICodeDocsRepository {
    detect(root: string): Promise<RunnerStatus[]>;
    scaffold(root: string, runner: RunnerId): Promise<ScaffoldFile[]>;
    writeScaffold(root: string, files: ScaffoldFile[]): Promise<{ written: string[] }>;
    countPages(dir: string): Promise<{ pages: number }>;
    coverage(root: string): Promise<DocCoverage[]>;
}
