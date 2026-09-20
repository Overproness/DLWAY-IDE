import { invoke } from '../../tauri_bridge';
import type {
    IKnowledgeBaseRepository,
    KbGraph,
    KbIndex,
    KbSearchHit,
} from '../../domain/modules/knowledgeBase';

export const knowledgeBaseRepository: IKnowledgeBaseRepository = {
    init(root: string) {
        return invoke<KbIndex>('kb_init', { root });
    },
    index(root: string) {
        return invoke<KbIndex>('kb_index', { root });
    },
    readPage(root: string, path: string) {
        return invoke<{ path: string; markdown: string; mtime: number }>('kb_read_page', { root, path });
    },
    writePage(root: string, path: string, markdown: string) {
        return invoke<{ mtime: number }>('kb_write_page', { root, path, markdown });
    },
    createPage(root: string, dir: string, title: string, body: string) {
        return invoke<{ path: string }>('kb_create_page', { root, dir, title, body });
    },
    deletePage(root: string, path: string) {
        return invoke<void>('kb_delete_page', { root, path });
    },
    renamePage(root: string, from: string, toTitle: string, updateLinks: boolean) {
        return invoke<{ path: string; rewritten: number }>('kb_rename_page', { root, from, toTitle, updateLinks });
    },
    search(root: string, query: string) {
        return invoke<KbSearchHit[]>('kb_search', { root, query });
    },
    graph(root: string) {
        return invoke<KbGraph>('kb_graph', { root });
    },
};
