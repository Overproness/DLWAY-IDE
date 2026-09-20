// Dependency Scanner (SCA) domain types — mirror sca.rs's wire format.
// Vulnerability findings themselves reuse the shared findings.ts types.

export interface LockfileInfo {
    ecosystem: string;
    path: string;
}

export interface ScaDetection {
    lockfiles: LockfileInfo[];
    java_available: boolean;
    dc_available: boolean;
}

export interface ScaSummary {
    total_deps: number;
    vulnerable: number;
    by_severity: Record<string, number>;
    fixable: number;
    files_scanned: number;
}

export interface ScanSnapshot {
    at: string;
    total_deps: number;
    vulnerable: number;
}

export interface LicenseInventory {
    counts: Record<string, number>;
    copyleft: string[];
}

export interface DcStatus {
    java_available: boolean;
    java_version?: string | null;
    dc_available: boolean;
}

export interface IScaRepository {
    detect(root: string): Promise<ScaDetection>;
    scan(root: string): Promise<ScaSummary>;
    licenses(root: string): Promise<LicenseInventory>;
    dcStatus(): Promise<DcStatus>;
    dcParse(root: string, reportPath: string): Promise<number>;
    snapshots(root: string): Promise<ScanSnapshot[]>;
}
