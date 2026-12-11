import { invoke } from '@tauri-apps/api/core';

export interface InstallInfo {
    os: string;
    arch: string;
    package: string;
    distro: string;
}

export const installInfo = (): Promise<InstallInfo> => invoke<InstallInfo>('install_info');
