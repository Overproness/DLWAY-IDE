import type { StateCreator } from 'zustand';
import type { AppState } from './index';
import {
    type ProviderName, type FeatureName, type ModelSelection, type ModelSelectionOptions,
    type ModelSelectionOfFeature, type GlobalSettings,
    defaultGlobalSettings, defaultModelSelectionOfFeature,
} from '../model_capabilities';

export interface SettingsSlice {
    tabPredictionEnabled: boolean;
    tabMultilineSuggestions: boolean;
    tabAcceptKey: 'Tab' | 'Enter';
    betaFastApply: boolean;
    betaSemanticSearch: boolean;
    betaShadowWorkspace: boolean;
    thermalGovernorEnabled: boolean;
    jitDecompressionEnabled: boolean;
    jitThreshold: number;
    networkProxyUrl: string;
    networkAllowInsecureTls: boolean;
    indexingEnabled: boolean;
    indexingDocsUrls: string[];
    iconThemeMapping: any;
    extensionContributions: any;
    modelSelectionOfFeature: ModelSelectionOfFeature;
    modelSelectionOptions: Partial<Record<FeatureName, Partial<Record<ProviderName, Record<string, ModelSelectionOptions>>>>>;
    voidGlobalSettings: GlobalSettings;
    currentReasoningBudget: number;
    currentReasoningEffort: string;
    isReasoningEnabled: boolean;

    setTabPredictionEnabled: (v: boolean) => void;
    setTabMultilineSuggestions: (v: boolean) => void;
    setTabAcceptKey: (k: 'Tab' | 'Enter') => void;
    setBetaFastApply: (v: boolean) => void;
    setBetaSemanticSearch: (v: boolean) => void;
    setBetaShadowWorkspace: (v: boolean) => void;
    setThermalGovernorEnabled: (v: boolean) => void;
    setJitDecompressionEnabled: (v: boolean) => void;
    setJitThreshold: (v: number) => void;
    setNetworkProxyUrl: (url: string) => void;
    setNetworkAllowInsecureTls: (v: boolean) => void;
    setIndexingEnabled: (v: boolean) => void;
    setIndexingDocsUrls: (urls: string[]) => void;
    setIconThemeMapping: (mapping: any) => void;
    setExtensionContributions: (contributions: any) => void;
    setModelSelectionForFeature: (feature: FeatureName, selection: ModelSelection | null) => void;
    setModelSelectionOptions: (feature: FeatureName, providerName: ProviderName, modelName: string, opts: ModelSelectionOptions) => void;
    setVoidGlobalSetting: <K extends keyof GlobalSettings>(key: K, value: GlobalSettings[K]) => void;
    setReasoningBudget: (v: number) => void;
    setReasoningEffort: (v: string) => void;
    setReasoningEnabled: (v: boolean) => void;
    importFromEditor: (source: 'vscode' | 'cursor' | 'windsurf' | 'cider') => Promise<void>;
}

export const createSettingsSlice: StateCreator<AppState, [], [], SettingsSlice> = (set, get) => ({
    tabPredictionEnabled: (() => { try { return localStorage.getItem('tab.predictionEnabled') !== '0'; } catch { return true; } })(),
    tabMultilineSuggestions: (() => { try { return localStorage.getItem('tab.multilineSuggestions') !== '0'; } catch { return true; } })(),
    tabAcceptKey: (() => { try { return (localStorage.getItem('tab.acceptKey') as 'Tab' | 'Enter') || 'Tab'; } catch { return 'Tab' as const; } })(),
    betaFastApply: (() => { try { return localStorage.getItem('beta.fastApply') !== '0'; } catch { return true; } })(),
    betaSemanticSearch: (() => { try { return localStorage.getItem('beta.semanticSearch') !== '0'; } catch { return true; } })(),
    betaShadowWorkspace: (() => { try { return localStorage.getItem('beta.shadowWorkspace') === '1'; } catch { return false; } })(),
    thermalGovernorEnabled: localStorage.getItem('thermalGovernorEnabled') !== 'false',
    jitDecompressionEnabled: localStorage.getItem('jitDecompressionEnabled') === 'true',
    jitThreshold: parseFloat(localStorage.getItem('jitThreshold') || '0.85'),
    networkProxyUrl: (() => { try { return localStorage.getItem('network.proxyUrl') || ''; } catch { return ''; } })(),
    networkAllowInsecureTls: (() => { try { return localStorage.getItem('network.allowInsecureTls') === '1'; } catch { return false; } })(),
    indexingEnabled: (() => { try { return localStorage.getItem('indexing.enabled') !== '0'; } catch { return true; } })(),
    indexingDocsUrls: (() => { try { const raw = localStorage.getItem('indexing.docsUrls'); if (!raw) return []; const arr = JSON.parse(raw); return Array.isArray(arr) ? arr.filter((s: any) => typeof s === 'string') : []; } catch { return []; } })(),
    iconThemeMapping: null,
    extensionContributions: { viewsContainers: { activitybar: [] }, views: {} },
    modelSelectionOfFeature: (() => { try { const saved = localStorage.getItem('void.modelSelectionOfFeature'); return saved ? JSON.parse(saved) : { ...defaultModelSelectionOfFeature }; } catch { return { ...defaultModelSelectionOfFeature }; } })(),
    modelSelectionOptions: {},
    voidGlobalSettings: (() => { try { const saved = localStorage.getItem('void.globalSettings'); return saved ? { ...defaultGlobalSettings, ...JSON.parse(saved) } : { ...defaultGlobalSettings }; } catch { return { ...defaultGlobalSettings }; } })(),
    currentReasoningBudget: parseInt(localStorage.getItem('reasoning.budget') || '1024'),
    currentReasoningEffort: localStorage.getItem('reasoning.effort') || 'low',
    isReasoningEnabled: localStorage.getItem('reasoning.enabled') === '1',

    setTabPredictionEnabled: (v) => { try { localStorage.setItem('tab.predictionEnabled', v ? '1' : '0'); } catch { } set({ tabPredictionEnabled: v }); },
    setTabMultilineSuggestions: (v) => { try { localStorage.setItem('tab.multilineSuggestions', v ? '1' : '0'); } catch { } set({ tabMultilineSuggestions: v }); },
    setTabAcceptKey: (k) => { try { localStorage.setItem('tab.acceptKey', k); } catch { } set({ tabAcceptKey: k }); },
    setBetaFastApply: (v) => { try { localStorage.setItem('beta.fastApply', v ? '1' : '0'); } catch { } set({ betaFastApply: v }); },
    setBetaSemanticSearch: (v) => { try { localStorage.setItem('beta.semanticSearch', v ? '1' : '0'); } catch { } set({ betaSemanticSearch: v }); },
    setBetaShadowWorkspace: (v) => { try { localStorage.setItem('beta.shadowWorkspace', v ? '1' : '0'); } catch { } set({ betaShadowWorkspace: v }); },
    setThermalGovernorEnabled: (v) => { try { localStorage.setItem('thermalGovernorEnabled', v ? 'true' : 'false'); } catch { } set({ thermalGovernorEnabled: v }); },
    setJitDecompressionEnabled: (v) => { try { localStorage.setItem('jitDecompressionEnabled', v ? 'true' : 'false'); } catch { } set({ jitDecompressionEnabled: v }); },
    setJitThreshold: (v) => { try { localStorage.setItem('jitThreshold', v.toString()); } catch { } set({ jitThreshold: v }); },
    setNetworkProxyUrl: (url) => { try { localStorage.setItem('network.proxyUrl', url); } catch { } set({ networkProxyUrl: url }); },
    setNetworkAllowInsecureTls: (v) => { try { localStorage.setItem('network.allowInsecureTls', v ? '1' : '0'); } catch { } set({ networkAllowInsecureTls: v }); },
    setIndexingEnabled: (v) => { try { localStorage.setItem('indexing.enabled', v ? '1' : '0'); } catch { } set({ indexingEnabled: v }); },
    setIndexingDocsUrls: (urls) => { try { localStorage.setItem('indexing.docsUrls', JSON.stringify(urls)); } catch { } set({ indexingDocsUrls: urls }); },
    setIconThemeMapping: (iconThemeMapping) => set({ iconThemeMapping }),
    setExtensionContributions: (extensionContributions) => set({ extensionContributions }),
    setModelSelectionForFeature: (feature, selection) => set((state: any) => {
        const next = { ...state.modelSelectionOfFeature, [feature]: selection };
        try { localStorage.setItem('void.modelSelectionOfFeature', JSON.stringify(next)); } catch { }
        return { modelSelectionOfFeature: next };
    }),
    setModelSelectionOptions: (feature, providerName, modelName, opts) => set((state: any) => ({
        modelSelectionOptions: { ...state.modelSelectionOptions, [feature]: { ...(state.modelSelectionOptions[feature] || {}), [providerName]: { ...((state.modelSelectionOptions[feature] || {})[providerName] || {}), [modelName]: opts } } },
    })),
    setVoidGlobalSetting: (key, value) => set((state: any) => {
        const next = { ...state.voidGlobalSettings, [key]: value };
        try { localStorage.setItem('void.globalSettings', JSON.stringify(next)); } catch { }
        return { voidGlobalSettings: next };
    }),
    setReasoningBudget: (v) => { try { localStorage.setItem('reasoning.budget', String(v)); } catch { } set({ currentReasoningBudget: v }); },
    setReasoningEffort: (v) => { try { localStorage.setItem('reasoning.effort', v); } catch { } set({ currentReasoningEffort: v }); },
    setReasoningEnabled: (v) => { try { localStorage.setItem('reasoning.enabled', v ? '1' : '0'); } catch { } set({ isReasoningEnabled: v }); },
    importFromEditor: async (source) => { try { const { invoke } = await import('@tauri-apps/api/core'); await invoke('import_editor_settings', { source }); } catch { } },
});


