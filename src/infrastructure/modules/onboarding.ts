import { invoke } from '../../tauri_bridge';
import type { IOnboardingRepository, OnboardingModel } from '../../domain/modules/onboarding';

export const onboardingRepository: IOnboardingRepository = {
    analyze(root: string) {
        return invoke<OnboardingModel>('onboarding_analyze', { root });
    },
    modelGet(root: string) {
        return invoke<OnboardingModel | null>('onboarding_model_get', { root });
    },
    modelSave(root: string, model: OnboardingModel) {
        return invoke<void>('onboarding_model_save', { root, model });
    },
    write(root: string, files: Array<[string, string]>) {
        return invoke<{ written: string[] }>('onboarding_write', { root, files });
    },
    readExisting(root: string) {
        return invoke<string | null>('onboarding_read_existing', { root });
    },
};
