// Adapter for the workspace architecture layout (Architecture Visualizer module).

import { invoke } from '../tauri_bridge';

export interface ArchitectureFileNode {
    id: number;
    path: string;
    functions: Array<{ name: string; line: number; type: string }>;
}

export interface ArchitectureImportEdge {
    from: string;
    to: string;
    line: number;
    kind: 'import' | 'require' | 'use' | 'include';
}

export interface ArchitectureGraphData {
    files: ArchitectureFileNode[];
    imports: ArchitectureImportEdge[];
    cycles: string[][];
    truncated: boolean;
    external_import_count: Record<string, number>;
}

export async function fetchWorkspaceArchitecture(root?: string): Promise<ArchitectureFileNode[]> {
    return invoke<ArchitectureFileNode[]>('workspace_architecture_layout', { root: root ?? null });
}

export async function fetchArchitectureGraph(root?: string): Promise<ArchitectureGraphData> {
    return invoke<ArchitectureGraphData>('workspace_architecture_graph', { root: root ?? null });
}
