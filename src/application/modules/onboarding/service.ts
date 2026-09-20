// Pure section renderers: OnboardingSection facts → markdown. Kept
// separate from the panel so regeneration/staleness logic is testable
// without a backend round-trip.

import type {
    CicdFacts,
    DirmapFacts,
    GlossaryFacts,
    OnboardingModel,
    OnboardingSection,
    OwnersFacts,
    PrereqFacts,
    RunFacts,
    SectionFacts,
    SetupFacts,
    SnapshotFacts,
} from '../../../domain/modules/onboarding';

const SCRIPT_HINTS: Record<string, string> = {
    dev: 'start the dev server',
    start: 'start the dev server',
    build: 'produce a production build',
    test: 'run the test suite',
    lint: 'run the linter',
    typecheck: 'run the TypeScript type checker',
};

function scriptHint(name: string): string {
    return SCRIPT_HINTS[name] ?? '';
}

function renderSnapshot(f: SnapshotFacts): string {
    const lines = [`## Project Snapshot`, ''];
    if (f.name) lines.push(`**${f.name}**${f.description ? ` — ${f.description}` : ''}`, '');
    if (f.languages.length > 0) {
        lines.push('Languages by file count:', '');
        for (const [ext, count] of f.languages) lines.push(`- \`.${ext}\`: ${count} files`);
        lines.push('');
    }
    lines.push(`Approximate lines of code: ${f.loc_estimate.toLocaleString()}${f.truncated ? ' (truncated — very large repo)' : ''}`);
    return lines.join('\n') + '\n';
}

function renderPrereqs(f: PrereqFacts): string {
    const lines = [`## Prerequisites`, ''];
    if (f.node_engine) lines.push(`- Node ${f.node_engine}`);
    if (f.has_rust) lines.push('- Rust toolchain (see `src-tauri/` or `Cargo.toml`)');
    if (f.has_python) lines.push('- Python 3');
    if (f.has_docker_compose) lines.push('- Docker + Docker Compose');
    lines.push('', 'Machine check (this computer):', '');
    for (const check of f.machine_checks) {
        lines.push(`- ${check.tool}: ${check.available ? `✓ ${check.version ?? 'available'}` : '✗ not found'}`);
    }
    return lines.join('\n') + '\n';
}

function renderSetup(f: SetupFacts): string {
    const lines = [`## Setup`, ''];
    if (f.install_commands.length > 0) {
        lines.push('```sh');
        lines.push(...f.install_commands);
        lines.push('```', '');
    }
    if (f.env_vars.length > 0) {
        lines.push('Environment variables (see `.env.example`):', '');
        for (const v of f.env_vars) lines.push(`- \`${v.key}\`${v.comment ? ` — ${v.comment}` : ''}`);
        lines.push('');
    }
    if (f.compose_services.length > 0) {
        lines.push(`Docker Compose services: ${f.compose_services.join(', ')}`);
    }
    return lines.join('\n') + '\n';
}

function renderRun(f: RunFacts): string {
    const lines = [`## Run / Test / Build`, ''];
    if (f.npm_scripts.length > 0) {
        lines.push('npm scripts:', '');
        for (const [name, cmd] of f.npm_scripts) {
            const hint = scriptHint(name);
            lines.push(`- \`npm run ${name}\` — \`${cmd}\`${hint ? ` (${hint})` : ''}`);
        }
        lines.push('');
    }
    if (f.cargo_aliases.length > 0) {
        lines.push(`cargo aliases: ${f.cargo_aliases.map((a) => `\`cargo ${a}\``).join(', ')}`, '');
    }
    if (f.make_targets.length > 0) {
        lines.push(`Makefile targets: ${f.make_targets.map((t) => `\`make ${t}\``).join(', ')}`);
    }
    return lines.join('\n') + '\n';
}

function renderDirmap(f: DirmapFacts): string {
    const lines = [`## Directory Map`, ''];
    for (const d of f.dirs) lines.push(`- \`${d.dir}/\` — ${d.purpose}`);
    return lines.join('\n') + '\n';
}

function renderOwners(f: OwnersFacts): string {
    const lines = [`## Who to Ask`, ''];
    if (!f.available) {
        lines.push('_git history unavailable — owners could not be determined._');
        return lines.join('\n') + '\n';
    }
    for (const o of f.owners) lines.push(`- \`${o.dir}/\`: ${o.top_committers.join(', ')}`);
    return lines.join('\n') + '\n';
}

function renderCicd(f: CicdFacts): string {
    const lines = [`## CI/CD`, ''];
    for (const w of f.workflows) lines.push(`- **${w.name}** — on ${w.on.join(', ')}; jobs: ${w.jobs.join(', ')}`);
    if (f.workflows.length === 0) lines.push('_No GitHub Actions workflows found._');
    return lines.join('\n') + '\n';
}

function renderGlossary(f: GlossaryFacts): string {
    const lines = [`## Glossary`, ''];
    for (const [term, count] of f.terms) lines.push(`- **${term}** _(seen ${count}× — fill in a definition)_`);
    if (f.terms.length === 0) lines.push('_No project-specific vocabulary detected._');
    return lines.join('\n') + '\n';
}

export function renderSection(facts: SectionFacts): string {
    switch (facts.id) {
        case 'snapshot':
            return renderSnapshot(facts);
        case 'prereqs':
            return renderPrereqs(facts);
        case 'setup':
            return renderSetup(facts);
        case 'run':
            return renderRun(facts);
        case 'dirmap':
            return renderDirmap(facts);
        case 'owners':
            return renderOwners(facts);
        case 'cicd':
            return renderCicd(facts);
        case 'glossary':
            return renderGlossary(facts);
        default:
            return '';
    }
}

export function renderFullDocument(model: OnboardingModel, projectName: string): string {
    const parts = [`# ${projectName} — Onboarding`, '', `_Generated ${model.analyzed_at}_`, ''];
    for (const section of model.sections) {
        parts.push(
            `<!-- dlway:onboarding:begin ${section.id} ${section.input_hash} -->`,
            renderSection(section.facts).trimEnd(),
            `<!-- dlway:onboarding:end ${section.id} -->`,
            '',
        );
    }
    return parts.join('\n');
}

/** True if `section.input_hash` differs from the hash recorded in `previous` for the same section id. */
export function isSectionStale(section: OnboardingSection, previous: OnboardingModel | null): boolean {
    if (!previous) return false;
    const prevSection = previous.sections.find((s) => s.id === section.id);
    if (!prevSection) return true;
    return prevSection.input_hash !== section.input_hash;
}

/**
 * Merges freshly-rendered section content into existing file text, keeping
 * anything outside the `dlway:onboarding` marker blocks untouched — so a
 * hand-edited paragraph above/below the generated sections survives
 * regeneration. A file with no markers at all is treated as pre-existing
 * hand-written content and the generated sections are appended after it.
 */
export function mergeIntoExisting(existing: string | null, model: OnboardingModel, projectName: string): string {
    const generated = renderFullDocument(model, projectName);
    if (existing === null || existing.trim().length === 0) {
        return generated;
    }
    if (!existing.includes('<!-- dlway:onboarding:begin')) {
        return `${existing.trimEnd()}\n\n${generated}`;
    }
    // Replace each begin/end block found in `existing`, in place; append any
    // new sections (not previously present) at the end.
    let result = existing;
    const seen = new Set<string>();
    for (const section of model.sections) {
        const re = new RegExp(`<!-- dlway:onboarding:begin ${section.id} [^>]*-->[\\s\\S]*?<!-- dlway:onboarding:end ${section.id} -->`);
        const block = `<!-- dlway:onboarding:begin ${section.id} ${section.input_hash} -->\n${renderSection(section.facts).trimEnd()}\n<!-- dlway:onboarding:end ${section.id} -->`;
        if (re.test(result)) {
            result = result.replace(re, block);
            seen.add(section.id);
        }
    }
    const missing = model.sections.filter((s) => !seen.has(s.id));
    if (missing.length > 0) {
        const appended = missing
            .map((s) => `<!-- dlway:onboarding:begin ${s.id} ${s.input_hash} -->\n${renderSection(s.facts).trimEnd()}\n<!-- dlway:onboarding:end ${s.id} -->`)
            .join('\n\n');
        result = `${result.trimEnd()}\n\n${appended}\n`;
    }
    return result;
}
