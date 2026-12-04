import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '../../tauri_bridge';
import { useStore } from '../../store';
import {
  OLLAMA_RAM_TIERS,
  OLLAMA_WIZARD_KEY,
  LOCAL_VERIFY_KEY,
  filterPresets,
} from '../../lib/ollamaPresets';
import { getKeybindingLabel } from '../../application/keybindings/keybindingService';
import { OLLAMA_SETUP_CLOSED_EVENT, OLLAMA_SETUP_EVENT } from '../../application/onboarding/firstRun';

type Step = 'intro' | 'detect' | 'pick' | 'pull' | 'done';
type RamTier = (typeof OLLAMA_RAM_TIERS)[number]['id'];

interface LibraryHit {
  name: string;
  ram_gb: number;
  tags: string[];
  desc: string;
}

function modelBase(name: string): string {
  return name.split(':')[0] ?? name;
}

function isInstalled(name: string, local: string[]): boolean {
  const base = modelBase(name);
  return local.some((m) => m === name || m.startsWith(`${base}:`) || modelBase(m) === base);
}

const OllamaFirstLaunchWizard: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>('intro');
  const [ollamaUp, setOllamaUp] = useState<boolean | null>(null);
  const [localModels, setLocalModels] = useState<string[]>([]);
  const [ramTier, setRamTier] = useState<RamTier>('mid');
  const [search, setSearch] = useState('');
  const [catalog, setCatalog] = useState<LibraryHit[]>([]);
  const [selected, setSelected] = useState<string>('qwen2.5-coder:7b');
  const [pulling, setPulling] = useState(false);
  const [pullError, setPullError] = useState('');
  const [busy, setBusy] = useState(false);

  const setOllamaServerMode = useStore((s) => s.setOllamaServerMode);
  const syncOllamaEndpoint = useStore((s) => s.syncOllamaEndpoint);
  const refreshAvailableModels = useStore((s) => s.refreshAvailableModels);
  const setAgentModel = useStore((s) => s.setAgentModel);
  const setInferenceBackend = useStore((s) => s.setInferenceBackend);
  const pullOllamaModel = useStore((s) => s.pullOllamaModel);
  const isPullingModel = useStore((s) => s.isPullingModel);

  const maxRam = OLLAMA_RAM_TIERS.find((t) => t.id === ramTier)?.maxGb ?? 16;

  // Opened from the first-run setup's AI step ("Download a model…"), no longer on its own at start
  // (docs/native-port/15 item 8). The setup re-checks Ollama when this one closes.
  useEffect(() => {
    const show = () => {
      setStep('intro');
      setOpen(true);
    };
    window.addEventListener(OLLAMA_SETUP_EVENT, show);
    return () => window.removeEventListener(OLLAMA_SETUP_EVENT, show);
  }, []);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) window.dispatchEvent(new Event(OLLAMA_SETUP_CLOSED_EVENT));
    wasOpen.current = open;
  }, [open]);

  const loadCatalog = useCallback(async (q: string) => {
    try {
      const hits = await invoke<LibraryHit[]>('search_ollama_library', {
        query: q,
        limit: 20,
      });
      setCatalog(hits);
    } catch {
      setCatalog([]);
    }
  }, []);

  const detectOllama = useCallback(async () => {
    setBusy(true);
    setStep('detect');
    try {
      await setOllamaServerMode?.('local');
      await syncOllamaEndpoint?.();
      const up = await invoke<boolean>('check_ollama_status');
      setOllamaUp(up);
      let models: string[] = [];
      if (up) {
        models = await invoke<string[]>('list_provider_models', { provider: 'ollama' });
        setLocalModels(models);
      }
      await loadCatalog('');
      const presets = filterPresets('', maxRam);
      const pick =
        presets.find((p) => p.recommended && isInstalled(p.name, models))?.name
        ?? presets.find((p) => p.recommended)?.name
        ?? presets[0]?.name
        ?? 'qwen2.5-coder:7b';
      setSelected(pick);
      setStep('pick');
    } catch {
      setOllamaUp(false);
      setStep('pick');
    } finally {
      setBusy(false);
    }
  }, [loadCatalog, maxRam, setOllamaServerMode, syncOllamaEndpoint]);

  useEffect(() => {
    if (step !== 'pick') return;
    const t = window.setTimeout(() => void loadCatalog(search), 200);
    return () => clearTimeout(t);
  }, [search, step, loadCatalog]);

  const presetCards = useMemo(() => filterPresets(search, maxRam), [search, maxRam]);

  const mergedResults = useMemo(() => {
    const seen = new Set<string>();
    const out: { name: string; desc: string; ram_gb: number; source: string }[] = [];
    for (const p of presetCards) {
      if (seen.has(p.name)) continue;
      seen.add(p.name);
      out.push({ name: p.name, desc: p.desc, ram_gb: p.ramGb, source: 'preset' });
    }
    for (const c of catalog) {
      if (seen.has(c.name)) continue;
      if (c.ram_gb > maxRam && maxRam < 999) continue;
      seen.add(c.name);
      out.push({ name: c.name, desc: c.desc, ram_gb: c.ram_gb, source: 'library' });
    }
    return out.slice(0, 16);
  }, [presetCards, catalog, maxRam]);

  const finishWizard = async (model: string) => {
    try {
      localStorage.setItem(OLLAMA_WIZARD_KEY, '1');
      localStorage.setItem(LOCAL_VERIFY_KEY, '1');
      localStorage.setItem('inferenceBackend', 'ollama');
    } catch { /* */ }
    setInferenceBackend?.('ollama');
    setOllamaServerMode?.('local');
    await syncOllamaEndpoint?.();
    setAgentModel?.(`Ollama|${model}`);
    try {
      localStorage.setItem('agentModel', `Ollama|${model}`);
    } catch { /* */ }
    await refreshAvailableModels?.('ollama');
    setStep('done');
    window.setTimeout(() => setOpen(false), 2200);
  };

  const onPullAndContinue = async () => {
    if (!selected) return;
    setPullError('');
    if (isInstalled(selected, localModels)) {
      await finishWizard(selected);
      return;
    }
    setStep('pull');
    setPulling(true);
    try {
      await pullOllamaModel?.(selected);
      const models = await invoke<string[]>('list_provider_models', { provider: 'ollama' });
      setLocalModels(models);
      if (!isInstalled(selected, models)) {
        setPullError('The download finished, but Ollama does not list the model yet. Try again, or pick a model you already have.');
        setStep('pick');
        return;
      }
      await finishWizard(selected);
    } catch (e: unknown) {
      setPullError(e instanceof Error ? e.message : String(e));
      setStep('pick');
    } finally {
      setPulling(false);
    }
  };

  const dismiss = () => {
    try {
      localStorage.setItem(OLLAMA_WIZARD_KEY, '1');
    } catch { /* */ }
    setOpen(false);
  };

  if (!open) return null;

  return (
    <div className="ollama-wizard-overlay" role="dialog" aria-modal="true" aria-labelledby="ollama-wizard-title">
      <div className="ollama-wizard-card">
        <header className="ollama-wizard-header">
          <span className="ollama-wizard-badge">Local-first</span>
          <h2 id="ollama-wizard-title">Run models on your own machine</h2>
          <p className="ollama-wizard-sub">
            DLWAY works with open models that run on your computer through Ollama, with the full agent and all
            its tools. You can add a cloud model later with your own API key.
          </p>
        </header>

        {step === 'intro' && (
          <div className="ollama-wizard-body">
            <ul className="ollama-wizard-list">
              <li>The agent talks to Ollama directly, with no extension to install</li>
              <li>Search Ollama&apos;s model library and download a model in one click</li>
              <li>After a local model edits your files, DLWAY opens the changes for you to review</li>
            </ul>
            <div className="ollama-wizard-actions">
              <button type="button" className="ollama-wizard-primary" onClick={() => void detectOllama()}>
                Set up Ollama
              </button>
              <button type="button" className="ollama-wizard-ghost" onClick={dismiss}>
                Skip, I&apos;ll use a cloud model
              </button>
            </div>
          </div>
        )}

        {step === 'detect' && (
          <div className="ollama-wizard-body ollama-wizard-center">
            <div className="ollama-wizard-spinner" aria-hidden />
            <p>{busy ? 'Looking for Ollama on localhost:11434…' : 'Checking…'}</p>
          </div>
        )}

        {(step === 'pick' || step === 'pull') && (
          <div className="ollama-wizard-body">
            {ollamaUp === false && (
              <div className="ollama-wizard-warn">
                Ollama is not running.{' '}
                <a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">
                  Install Ollama
                </a>{' '}
                and click Check again, or skip and use a cloud model.
              </div>
            )}

            <div className="ollama-wizard-row">
              <label className="ollama-wizard-label">Your computer&apos;s memory</label>
              <div className="ollama-wizard-chips">
                {OLLAMA_RAM_TIERS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`ollama-wizard-chip${ramTier === t.id ? ' is-active' : ''}`}
                    onClick={() => setRamTier(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="ollama-wizard-row">
              <label className="ollama-wizard-label" htmlFor="ollama-search">
                Search models
              </label>
              <input
                id="ollama-search"
                className="ollama-wizard-input"
                placeholder="e.g. qwen coder, deepseek, llama…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                disabled={step === 'pull'}
              />
            </div>

            <div className="ollama-wizard-models">
              {mergedResults.map((m) => {
                const installed = isInstalled(m.name, localModels);
                return (
                  <button
                    key={m.name}
                    type="button"
                    className={`ollama-wizard-model${selected === m.name ? ' is-selected' : ''}`}
                    onClick={() => setSelected(m.name)}
                    disabled={step === 'pull'}
                  >
                    <span className="ollama-wizard-model-name">{m.name}</span>
                    <span className="ollama-wizard-model-meta">
                      ~{m.ram_gb} GB · {installed ? '✓ installed' : 'not downloaded yet'}
                    </span>
                    <span className="ollama-wizard-model-desc">{m.desc}</span>
                  </button>
                );
              })}
            </div>

            {pullError && <p className="ollama-wizard-error">{pullError}</p>}

            <div className="ollama-wizard-actions">
              <button
                type="button"
                className="ollama-wizard-primary"
                disabled={!selected || pulling || isPullingModel || step === 'pull'}
                onClick={() => void onPullAndContinue()}
              >
                {pulling || isPullingModel
                  ? 'Downloading model…'
                  : isInstalled(selected, localModels)
                    ? 'Use this model'
                    : `Download ${selected} and start`}
              </button>
              <button type="button" className="ollama-wizard-ghost" onClick={() => void detectOllama()}>
                Check again
              </button>
              <button type="button" className="ollama-wizard-ghost" onClick={dismiss}>
                Skip
              </button>
            </div>
          </div>
        )}

        {step === 'done' && (
          <div className="ollama-wizard-body ollama-wizard-center">
            <p className="ollama-wizard-success">✓ Your local model is ready. Press <kbd>{getKeybindingLabel('agent.action.focusChat') ?? 'Ctrl+Alt+I'}</kbd> to open the chat.</p>
            <p className="ollama-wizard-sub">After a local model edits your files, DLWAY opens the changes for you to review.</p>
          </div>
        )}
      </div>
    </div>
  );
};

export default OllamaFirstLaunchWizard;
