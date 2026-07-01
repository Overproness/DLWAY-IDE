import React, { useEffect, useState } from 'react';
import { invoke } from '../tauri_bridge';

type ApiKeys = Record<string, string>;

const AccountSettingsPanel: React.FC = () => {
    const [keys, setKeys] = useState<ApiKeys>({});
    const [status, setStatus] = useState('');

    useEffect(() => {
        invoke<ApiKeys>('get_api_keys')
            .then(setKeys)
            .catch(() => setKeys({}));
    }, []);

    const updateKey = (name: string, value: string) => {
        setKeys((current) => ({ ...current, [name]: value }));
    };

    const save = async () => {
        setStatus('Saving...');
        try {
            await invoke('set_api_keys', { keys });
            setStatus('Saved');
        } catch (error) {
            setStatus(`Save failed: ${String(error)}`);
        }
    };

    return (
        <div style={{ maxWidth: 680 }}>
            <div className="settings-card">
                <div className="settings-card-title">Accounts</div>
                <p className="settings-section-subtitle">
                    Configure provider credentials used by local agent and model integrations.
                </p>
                {['openai', 'anthropic', 'ollama'].map((name) => (
                    <label key={name} className="settings-label" style={{ display: 'block', marginBottom: 12 }}>
                        <span style={{ display: 'block', marginBottom: 6, textTransform: 'capitalize' }}>{name}</span>
                        <input
                            className="settings-input"
                            type={name === 'ollama' ? 'text' : 'password'}
                            value={keys[name] ?? ''}
                            placeholder={name === 'ollama' ? 'Optional bearer token' : 'API key'}
                            onChange={(event) => updateKey(name, event.target.value)}
                            style={{ width: '100%' }}
                        />
                    </label>
                ))}
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <button type="button" className="settings-button" onClick={save}>
                        Save
                    </button>
                    {status && <span style={{ fontSize: 12, opacity: 0.7 }}>{status}</span>}
                </div>
            </div>
        </div>
    );
};

export default AccountSettingsPanel;
