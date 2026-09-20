import { invoke } from '../../tauri_bridge';
import type {
    IApiDocsRepository,
    OpenApiModel,
    SpecCandidate,
    TryRequestPayload,
    TryResponsePayload,
} from '../../domain/modules/apiDocs';

export const apiDocsRepository: IApiDocsRepository = {
    detect(root: string) {
        return invoke<SpecCandidate[]>('apidocs_detect', { root });
    },
    parseFile(root: string, path: string) {
        return invoke<OpenApiModel>('apidocs_parse', { root, path });
    },
    parseText(text: string) {
        return invoke<OpenApiModel>('apidocs_parse_text', { text });
    },
    readText(root: string, path: string) {
        return invoke<string>('apidocs_read_text', { root, path });
    },
    save(root: string, path: string, text: string) {
        return invoke<{ mtime: number }>('apidocs_save', { root, path, text });
    },
    tryRequest(req: TryRequestPayload) {
        return invoke<TryResponsePayload>('apidocs_try_request', { req });
    },
    writeExport(path: string, html: string) {
        return invoke<void>('apidocs_write_export', { path, html });
    },
};
