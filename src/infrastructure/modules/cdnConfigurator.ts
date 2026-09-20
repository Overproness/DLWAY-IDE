import { invoke } from '../../tauri_bridge';
import type { CachePolicy, GeneratedFile, ICdnConfiguratorRepository, LiveCheckResult, ParsedExisting } from '../../domain/modules/cdnConfigurator';

export const cdnConfiguratorRepository: ICdnConfiguratorRepository = {
    policyGet(root: string) {
        return invoke<CachePolicy>('cdn_policy_get', { root });
    },
    policySave(root: string, policy: CachePolicy) {
        return invoke<void>('cdn_policy_save', { root, policy });
    },
    writeFiles(root: string, files: GeneratedFile[]) {
        return invoke<string[]>('cdn_write_files', { root, files });
    },
    parseExisting(root: string, path: string) {
        return invoke<ParsedExisting>('cdn_parse_existing', { root, path });
    },
    liveCheck(url: string) {
        return invoke<LiveCheckResult>('cdn_live_check', { url });
    },
};
