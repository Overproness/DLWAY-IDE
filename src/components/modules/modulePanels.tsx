// Registry of native module panels. Adding a module panel means adding
// exactly one entry here — moduleLauncher.ts, Workbench.tsx, and the
// command palette all consume this map instead of hardcoding component ids.

import { lazy, type LazyExoticComponent, type ComponentType } from 'react';

export type ModulePanelMeta = {
    /** Must equal the catalog's component_id / installed module id. */
    id: string;
    title: string;
    codicon: string;
    Component: LazyExoticComponent<ComponentType<Record<string, never>>>;
};

export const MODULE_PANELS: Record<string, ModulePanelMeta> = {
    'portable-projects': {
        id: 'portable-projects',
        title: 'Portable Projects',
        codicon: 'rocket',
        Component: lazy(() => import('./portable/PortableProjectsPanel')),
    },
    'accessibility-checker': {
        id: 'accessibility-checker',
        title: 'Accessibility',
        codicon: 'accessibility',
        Component: lazy(() => import('./a11y/A11yPanel')),
    },
    'executive-summary': {
        id: 'executive-summary',
        title: 'Executive Summary',
        codicon: 'graph',
        Component: lazy(() => import('./exec-summary/ExecSummaryPanel')),
    },
    'compliance-reports': {
        id: 'compliance-reports',
        title: 'Compliance Reports',
        codicon: 'file-pdf',
        Component: lazy(() => import('./compliance-reports/ComplianceReportsPanel')),
    },
    'dependency-check-sca': {
        id: 'dependency-check-sca',
        title: 'Dependency Scanner',
        codicon: 'package',
        Component: lazy(() => import('./sca/ScaPanel')),
    },
    'nist-compliance': {
        id: 'nist-compliance',
        title: 'NIST Compliance',
        codicon: 'shield',
        Component: lazy(() => import('./nist/NistPanel')),
    },
    'pci-dss-auditor': {
        id: 'pci-dss-auditor',
        title: 'PCI-DSS Auditor',
        codicon: 'credit-card',
        Component: lazy(() => import('./pci/PciPanel')),
    },
    'gdpr-checker': {
        id: 'gdpr-checker',
        title: 'GDPR Checker',
        codicon: 'law',
        Component: lazy(() => import('./gdpr/GdprPanel')),
    },
    'owasp-top10': {
        id: 'owasp-top10',
        title: 'OWASP Top 10',
        codicon: 'shield',
        Component: lazy(() => import('./owasp/OwaspPanel')),
    },
    'architecture-visualizer': {
        id: 'architecture-visualizer',
        title: 'Architecture Visualizer',
        codicon: 'type-hierarchy-sub',
        Component: lazy(() => import('./WorkspaceArchitecturePanel')),
    },
    'knowledge-base': {
        id: 'knowledge-base',
        title: 'Knowledge Base',
        codicon: 'book',
        Component: lazy(() => import('./knowledge-base/KnowledgeBasePanel')),
    },
    'api-docs-swagger': {
        id: 'api-docs-swagger',
        title: 'API Docs',
        codicon: 'symbol-interface',
        Component: lazy(() => import('./api-docs/ApiDocsPanel')),
    },
    'code-docs-generator': {
        id: 'code-docs-generator',
        title: 'Code Docs',
        codicon: 'book',
        Component: lazy(() => import('./code-docs/CodeDocsPanel')),
    },
    'runbook-generator': {
        id: 'runbook-generator',
        title: 'Runbooks',
        codicon: 'checklist',
        Component: lazy(() => import('./runbooks/RunbooksPanel')),
    },
    'onboarding-docs': {
        id: 'onboarding-docs',
        title: 'Onboarding Docs',
        codicon: 'mortar-board',
        Component: lazy(() => import('./onboarding/OnboardingPanel')),
    },
    'doc-generator': {
        id: 'doc-generator',
        title: 'Docs Hub',
        codicon: 'library',
        Component: lazy(() => import('./docs-hub/DocsHubPanel')),
    },
    'bundle-analyzer': {
        id: 'bundle-analyzer',
        title: 'Bundle Analyzer',
        codicon: 'package',
        Component: lazy(() => import('./bundle-analyzer/BundleAnalyzerPanel')),
    },
    'image-optimizer': {
        id: 'image-optimizer',
        title: 'Image Optimizer',
        codicon: 'file-media',
        Component: lazy(() => import('./image-optimizer/ImageOptimizerPanel')),
    },
    'caching-tester': {
        id: 'caching-tester',
        title: 'Caching Tester',
        codicon: 'database',
        Component: lazy(() => import('./caching-tester/CachingTesterPanel')),
    },
    'db-query-optimizer': {
        id: 'db-query-optimizer',
        title: 'Query Optimizer',
        codicon: 'database',
        Component: lazy(() => import('./db-optimizer/DbOptimizerPanel')),
    },
    'cdn-configurator': {
        id: 'cdn-configurator',
        title: 'CDN Configurator',
        codicon: 'cloud',
        Component: lazy(() => import('./cdn-configurator/CdnConfiguratorPanel')),
    },
    'lighthouse-ci': {
        id: 'lighthouse-ci',
        title: 'Lighthouse CI',
        codicon: 'pulse',
        Component: lazy(() => import('./lighthouse/LighthousePanel')),
    },
    'performance-profiler': {
        id: 'performance-profiler',
        title: 'Performance Hub',
        codicon: 'dashboard',
        Component: lazy(() => import('./perf-hub/PerfHubPanel')),
    },
    // 'ml-training-ui' (the IDE's own visual model builder) is retired: the Studio's Model Builder replaces it
    // (docs/mvs/30-consolidation.md X-4). Its files stay in ./model-builder until they are deleted.
    'dvc-integration': {
        id: 'dvc-integration',
        title: 'DVC',
        codicon: 'versions',
        Component: lazy(() => import('./dvc/DvcPanel')),
    },
    'mlflow-tracker': {
        id: 'mlflow-tracker',
        title: 'Experiment Tracker',
        codicon: 'graph-line',
        Component: lazy(() => import('./experiments/ExperimentTrackerPanel')),
    },
    'model-serving': {
        id: 'model-serving',
        title: 'Model Serving',
        codicon: 'server-process',
        Component: lazy(() => import('./serving/ModelServingPanel')),
    },
    'feature-store': {
        id: 'feature-store',
        title: 'Feature Store',
        codicon: 'symbol-structure',
        Component: lazy(() => import('./feature-store/FeatureStorePanel')),
    },
    'model-monitoring': {
        id: 'model-monitoring',
        title: 'Model Monitoring',
        codicon: 'pulse',
        Component: lazy(() => import('./monitoring/MonitoringPanel')),
    },
    automl: {
        id: 'automl',
        title: 'AutoML',
        codicon: 'beaker',
        Component: lazy(() => import('./automl/AutoMlPanel')),
    },
    'mlops-pipelines': {
        id: 'mlops-pipelines',
        title: 'MLOps Pipelines',
        codicon: 'type-hierarchy',
        Component: lazy(() => import('./pipelines/MlopsPipelinesPanel')),
    },
};
