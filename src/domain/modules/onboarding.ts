// Onboarding Docs domain types — mirror onboarding.rs's wire format
// exactly, including the internally-tagged SectionFacts enum (tag: "id").

export interface MachineCheck {
    tool: string;
    available: boolean;
    version?: string | null;
}

export interface SnapshotFacts {
    id: 'snapshot';
    name?: string | null;
    description?: string | null;
    languages: Array<[string, number]>;
    loc_estimate: number;
    truncated: boolean;
}

export interface PrereqFacts {
    id: 'prereqs';
    node_engine?: string | null;
    has_rust: boolean;
    has_python: boolean;
    has_docker_compose: boolean;
    machine_checks: MachineCheck[];
}

export interface EnvVarFact {
    key: string;
    comment?: string | null;
}

export interface SetupFacts {
    id: 'setup';
    install_commands: string[];
    env_vars: EnvVarFact[];
    compose_services: string[];
}

export interface RunFacts {
    id: 'run';
    npm_scripts: Array<[string, string]>;
    cargo_aliases: string[];
    make_targets: string[];
}

export interface DirFact {
    dir: string;
    purpose: string;
}

export interface DirmapFacts {
    id: 'dirmap';
    dirs: DirFact[];
}

export interface OwnerFact {
    dir: string;
    top_committers: string[];
}

export interface OwnersFacts {
    id: 'owners';
    available: boolean;
    owners: OwnerFact[];
}

export interface WorkflowFact {
    name: string;
    on: string[];
    jobs: string[];
}

export interface CicdFacts {
    id: 'cicd';
    workflows: WorkflowFact[];
}

export interface GlossaryFacts {
    id: 'glossary';
    terms: Array<[string, number]>;
}

export type SectionFacts = SnapshotFacts | PrereqFacts | SetupFacts | RunFacts | DirmapFacts | OwnersFacts | CicdFacts | GlossaryFacts;

export interface OnboardingSection {
    id: string;
    input_hash: string;
    facts: SectionFacts;
}

export interface OnboardingModel {
    analyzed_at: string;
    sections: OnboardingSection[];
}

export interface IOnboardingRepository {
    analyze(root: string): Promise<OnboardingModel>;
    modelGet(root: string): Promise<OnboardingModel | null>;
    modelSave(root: string, model: OnboardingModel): Promise<void>;
    write(root: string, files: Array<[string, string]>): Promise<{ written: string[] }>;
    readExisting(root: string): Promise<string | null>;
}
