/**
 * The one way to install from the store: look at the extension's safety
 * signals, ask the person when anything is off (or the publisher is new to
 * them), then let the backend download, verify and install it.
 */
import {
    assessExtensionSafety,
    type KnownExtension,
    type SafetyAssessment,
} from '../../domain/extensions/extensionSafety';
import { fetchExtensionSafety, installFromOpenVsx } from '../../infrastructure/extensions/marketplaceSafety';
import { useStore } from '../../store';

export class InstallCancelled extends Error {
    constructor() {
        super('Installation cancelled');
    }
}

/** Popular extensions from the gallery, for lookalike-name checks. */
function knownExtensions(): KnownExtension[] {
    const popular: any[] = (useStore.getState() as any).popularExtensions || [];
    return popular.map((e) => ({
        id: `${e.namespace || e.publisher}.${e.name}`,
        name: e.name,
        displayName: e.displayName,
        downloadCount: e.downloadCount,
    }));
}

export async function assessBeforeInstall(publisher: string, name: string, version?: string): Promise<SafetyAssessment> {
    const info = await fetchExtensionSafety(publisher, name, version);
    return assessExtensionSafety(info, knownExtensions());
}

/**
 * Install `publisher.name@version` from Open VSX. Throws InstallCancelled if
 * the person says no, or an Error explaining why it was refused.
 */
export async function installExtensionSafely(publisher: string, name: string, version: string): Promise<any> {
    const store = useStore.getState() as any;
    let assessment: SafetyAssessment;
    try {
        assessment = await assessBeforeInstall(publisher, name, version);
    } catch (error) {
        // Without safety data, still ask; the backend checks the download regardless.
        assessment = {
            level: 'caution',
            warnings: [`Could not load safety information from Open VSX (${String(error).slice(0, 120)}).`],
            assurances: [],
        };
    }
    if (assessment.level === 'blocked') throw new Error(assessment.warnings[0]);

    const trusted = await store.requestExtensionTrust(publisher, name, version, assessment);
    if (!trusted) throw new InstallCancelled();

    const meta = await installFromOpenVsx(publisher, name, version);
    store.addInstalledExtension?.(meta);
    return meta;
}
