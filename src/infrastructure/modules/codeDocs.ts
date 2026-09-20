import { invoke } from '../../tauri_bridge';
import type { DocCoverage, ICodeDocsRepository, RunnerId, RunnerStatus, ScaffoldFile } from '../../domain/modules/codeDocs';

export const codeDocsRepository: ICodeDocsRepository = {
    detect(root: string) {
        return invoke<RunnerStatus[]>('codedocs_detect', { root });
    },
    scaffold(root: string, runner: RunnerId) {
        return invoke<ScaffoldFile[]>('codedocs_scaffold', { root, runner });
    },
    writeScaffold(root: string, files: ScaffoldFile[]) {
        return invoke<{ written: string[] }>('codedocs_write_scaffold', { root, files });
    },
    countPages(dir: string) {
        return invoke<{ pages: number }>('codedocs_count_pages', { dir });
    },
    coverage(root: string) {
        return invoke<DocCoverage[]>('codedocs_coverage', { root });
    },
};
